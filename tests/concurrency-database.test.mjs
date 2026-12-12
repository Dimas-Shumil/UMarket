import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {createOrder} from '../services/order.service.js';

test('08.6.6: real row-lock contention, two independent checkout transactions, atomic losing basket',async t=>{
 const {sql,db,db2}=await isolatedQaDatabase(t),crypt=security('ab'.repeat(32));
 const branch=await db.branch.findFirstOrThrow({where:{active:true}});
 const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'QA'}}),content='QA only';
 const consent=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content,contentHash:createHash('sha256').update(content).digest('hex'),status:'PUBLISHED',publishedAt:new Date()}});
 const model=await db.product.create({data:{name:'QA ring',slug:'qa-866-ring',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const asset=await db.asset.create({data:{objectKey:'site/images/qa-866.webp',mimeType:'image/webp',sizeBytes:12n,checksum:'qa-866',access:'PUBLIC'}});
 await db.productMedia.create({data:{productId:model.id,assetId:asset.id,kind:'photo'}});
 const item=()=>db.item.create({data:{sku:randomUUID().toUpperCase(),productId:model.id,branchId:branch.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 const [common,left,right]=await Promise.all([item(),item(),item()]);
 async function buyer(items){const {session}=await issueSession(db,crypt),list=await db.shoppingList.create({data:{guestSessionId:session.id}}),lines=[];for(const it of items)lines.push(await db.cartLine.create({data:{listId:list.id,itemId:it.id}}));const input={lineIds:lines.map(l=>l.id),fulfillmentMethod:'PICKUP',pickupBranch:branch.publicSlug};const q=await checkoutQuote(db,session,input,crypt);return {session,list,p:{...input,quote:q.quote,operationId:randomUUID(),firstName:'QA',phone:'+79990000001',email:randomUUID()+'@example.test',paymentMethod:'CASH',consent:true,consentVersionId:consent.id}};}
 const a=await buyer([common,left]),b=await buyer([common,right]);let pending,observed=false;
 await sql.query('BEGIN');
 try{
  await sql.query('SELECT id FROM "Item" WHERE id=$1 FOR UPDATE',[common.id]);
  pending=Promise.allSettled([createOrder(db,a.session,a.p,crypt,'qa866'),createOrder(db2,b.session,b.p,crypt,'qa866')]);
  const until=Date.now()+4000;do{const {rows:[r]}=await sql.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting');if(r.waiting){observed=true;break;}await delay(50);}while(Date.now()<until);
 }finally{await sql.query('ROLLBACK');}
 const results=await pending;assert.ok(observed,'QA real row-lock wait was not observed');
 const wins=results.filter(r=>r.status==='fulfilled'),losses=results.filter(r=>r.status==='rejected');assert.equal(wins.length,1);assert.equal(losses.length,1);assert.equal(losses[0].reason.status,409);
 const winner=results[0].status==='fulfilled'?a:b,loser=winner===a?b:a;
 assert.equal(await db.order.count({where:{guestSessionId:winner.session.id}}),1);assert.equal(await db.order.count({where:{guestSessionId:loser.session.id}}),0);
 assert.equal(await db.reservation.count({where:{status:'ACTIVE'}}),2);assert.equal(await db.orderItem.count(),2);assert.equal(await db.offlineSale.count(),0);assert.equal(await db.cartLine.count({where:{listId:loser.list.id}}),2);assert.equal(await db.cartLine.count({where:{listId:winner.list.id}}),0);
});
