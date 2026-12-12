import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import net from 'node:net';
import {poll} from './polling.mjs';
import {extractVerificationCode,extractAuthLink,matches,subjects} from './mailpit.mjs';
import {scenario,assertOwnedScenario,scenarioPattern} from './scenario-accounts.mjs';
import {startGate} from './smtp-gate.mjs';
const id='22222222-2222-4222-8222-222222222222',token='x'.repeat(43),origin='http://127.0.0.1:3001';
test('mail parser accepts one code and exact recipient/subject, rejects ambiguous content',()=>{
 assert.equal(extractVerificationCode({Text:'Код подтверждения: 001234\r\n'}),'001234');
 assert.throws(()=>extractVerificationCode({Text:'Код подтверждения: 123456\nКод подтверждения: 654321'}));
 assert.throws(()=>extractVerificationCode({Text:'Номер 123456'}));
 const msg={Subject:subjects.VERIFY_EMAIL,To:[{Address:'qa@example.test'}]};assert.equal(matches(msg,'qa@example.test','VERIFY_EMAIL'),true);assert.equal(matches(msg,'other@example.test','VERIFY_EMAIL'),false);assert.equal(matches({...msg,To:[...msg.To,{Address:'other@example.test'}]},'qa@example.test','VERIFY_EMAIL'),false);
});
test('links must be exact local route, expected challenge and unique fragment fields',()=>{
 const url=`${origin}/reset-password#id=${id}&token=${token}`;assert.equal(extractAuthLink({Text:'Откройте '+url},'RESET_PASSWORD',id).secret,token);
 for(const invalid of [url.replace(origin,'https://evil.test'),url.replace('/reset-password','/admin/reset-password'),url.replace('#','?'),url+'&id='+id,url+'&extra=1',url.replace(token,'short'),url+' '+url])assert.throws(()=>extractAuthLink({Text:invalid},'RESET_PASSWORD',id));
 assert.throws(()=>extractAuthLink({Text:url},'RESET_PASSWORD','33333333-3333-4333-8333-333333333333'));
});
test('scenario identities are unique, tied to run, and never permit fixture writes',()=>{const run='a'.repeat(32),a=scenario('register',run),b=scenario('register',run);assert.notEqual(a.email,b.email);assert.notEqual(a.password,b.password);assert.match(a.email,new RegExp(scenarioPattern));assert.ok(a.email.includes(run));assert.doesNotThrow(()=>assertOwnedScenario(a.email));assert.throws(()=>assertOwnedScenario('qa-owner@example.test'));assert.throws(()=>assertOwnedScenario(a.email.replace(run,'b'.repeat(32))));assert.throws(()=>scenario('register','bad'));});
test('bounded polling returns value and fails with controlled label',async()=>{let n=0;assert.equal(await poll(()=>++n===3?'ready':null,{interval:2,timeout:100}), 'ready');await assert.rejects(poll(()=>false,{interval:2,timeout:15,label:'test condition'}),/QA timeout: test condition/);});
test('TCP gate forwards local bytes, rejects before upstream and restores',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'qa-gate-test-'));let accepted=0;const upstream=net.createServer(s=>{accepted++;s.end('220 test ready\r\n');});let gate;
 try{await new Promise((ok,fail)=>{upstream.once('error',fail);upstream.listen(0,'127.0.0.1',ok);});gate=await startGate(dir,{upstreamPort:upstream.address().port});const read=()=>new Promise((ok,fail)=>{let text='';const s=net.connect(gate.port,'127.0.0.1');s.setTimeout(3000,()=>s.destroy(new Error('timeout')));s.on('data',d=>text+=d);s.on('error',fail);s.on('close',()=>ok(text));});assert.equal(await read(),'220 test ready\r\n');await writeFile(gate.file,'fail');assert.equal(await read(),'');assert.equal(accepted,1);await writeFile(gate.file,'pass');assert.equal(await read(),'220 test ready\r\n');assert.equal(accepted,2);}finally{await gate?.close();if(upstream.listening)await new Promise(ok=>upstream.close(ok));await rm(dir,{recursive:true,force:true});}
});

test('database helper rejects fixture account before opening a database connection',async()=>{const {user}=await import('./database.mjs');await assert.rejects(user('qa-owner@example.test'),/QA non-scenario account/);});

// Public consultation DTO omits version; the scenario supplies the persisted version.
import {requestMailKey} from './trade-mail.mjs';
test('request mail keys use the actual positive version, never undefined',()=>{
 const row={id:'qa-consultation',number:'QA-123',status:'NEW'};
 assert.throws(()=>requestMailKey('CONSULTATION_EVENT',row.id,'CREATE',row.version,true),/QA invalid trade mail version/);
 assert.equal(requestMailKey('CONSULTATION_EVENT',row.id,'CREATE',1,true),'CONSULTATION_EVENT:qa-consultation:CREATE:1:true');
 assert.equal(requestMailKey('CONSULTATION_EVENT',row.id,'ASSIGN',2,true),'CONSULTATION_EVENT:qa-consultation:ASSIGN:2:true');
 assert.equal(requestMailKey('FITTING_EVENT',row.id,'CREATE',1,false),'FITTING_EVENT:qa-consultation:CREATE:1:false');
 for(const value of [null,0,-1,1.5,'1',NaN])assert.throws(()=>requestMailKey('CONSULTATION_EVENT',row.id,'CREATE',value,true),/QA invalid trade mail version/);
});

import {extractOrderClaim} from './mailpit.mjs';
test('order claim letter parser requires exact order number and one full token',()=>{
 const text='Заказ QA-123. Код подтверждения (15 минут): '+token;
 assert.equal(extractOrderClaim({Text:text+'\r\n'},'QA-123'),token);
 for(const bad of [text+' '+token,text.replace('QA-123','QA-124'),text.replace(token,'short'),text+'\n'+text])assert.throws(()=>extractOrderClaim({Text:bad},'QA-123'));
});
