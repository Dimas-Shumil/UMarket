import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {deliverOne} from '../services/mail.service.js';
function gate(){let release;const promise=new Promise(r=>release=r);return {promise,release};}
async function bounded(p){let timer;try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('QA mail gate timeout')),5000);})]);}finally{clearTimeout(timer);}}
test('08.6.6: competing mail workers, stale lease fencing, dedup and obsolete challenge',async t=>{
 const {db,db2}=await isolatedQaDatabase(t),crypt=security('ab'.repeat(32)),env={APP_URL:'http://127.0.0.1:3001'},from='qa@example.test';
 async function fixture(){const email=randomUUID()+'@example.test',u=await db.user.create({data:{email,emailKey:email,passwordHash:'qa',status:'ACTIVE'}});const c=await db.authChallenge.create({data:{purpose:'VERIFY_EMAIL',targetEmail:email,secretDigest:'qa',expiresAt:new Date(Date.now()+300000),userId:u.id}});const data={kind:'AUTH_EMAIL',operationId:c.id,dedupKey:'qa866:'+c.id,payload:crypt.seal({address:email,secret:'123456'})};const j=await db.outboxMessage.create({data});return {c,j,data,email};}
 const read=j=>db.outboxMessage.findUniqueOrThrow({where:{id:j.id}});
 const deliver=(client,send)=>deliverOne(client,crypt,send,env,from);
 const one=await fixture();let sends=0;const start=gate(),finish=gate();
 const first=deliver(db,async m=>{assert.equal(m.to,one.email);sends++;start.release();await finish.promise;});first.catch(()=>{});
 try{await bounded(start.promise);await deliver(db2,async()=>{sends++;});assert.equal(sends,1);}finally{finish.release();await first;}
 assert.equal((await read(one.j)).status,'SENT');assert.equal((await read(one.j)).attempts,1);await assert.rejects(db.outboxMessage.create({data:one.data}),e=>e.code==='P2002');
 const two=await fixture(),entered=gate(),resume=gate();let attempts=0;
 const stale=deliver(db,async()=>{attempts++;entered.release();await resume.promise;throw new Error('synthetic late failure');});stale.catch(()=>{});
 try{await bounded(entered.promise);assert.equal((await db.outboxMessage.updateMany({where:{id:two.j.id,status:'PROCESSING',attempts:1},data:{lockedUntil:new Date(Date.now()-1000)}})).count,1);await deliver(db2,async m=>{assert.equal(m.to,two.email);attempts++;});assert.equal((await read(two.j)).status,'SENT');}finally{resume.release();await stale;}
 const final=await read(two.j);assert.equal(attempts,2);assert.equal(final.attempts,2);assert.equal(final.status,'SENT');assert.deepEqual(final.payload,{});assert.equal(final.lastErrorCode,null);
 const obsolete=await fixture();await db.authChallenge.update({where:{id:obsolete.c.id},data:{consumedAt:new Date(),secretDigest:'consumed'}});let unexpected=0;await deliver(db,async()=>{unexpected++;});assert.equal(unexpected,0);assert.equal((await read(obsolete.j)).lastErrorCode,'OBSOLETE');
 const retry=await fixture();await deliver(db,async()=>{throw new Error('synthetic transport failure');});assert.equal((await read(retry.j)).status,'PENDING');await db.outboxMessage.update({where:{id:retry.j.id},data:{nextAttemptAt:new Date(Date.now()-1000)}});await deliver(db2,async m=>assert.equal(m.to,retry.email));assert.equal((await read(retry.j)).status,'SENT');assert.equal((await read(retry.j)).attempts,2);
});
