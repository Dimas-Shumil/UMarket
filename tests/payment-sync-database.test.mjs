import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {createOrder,cancelOrder,decideDelivery} from '../services/order.service.js';
import {adminOrderOperation} from '../services/admin-order.service.js';
import {createPaymentSyncQa} from '../services/payments/payment-sync-worker.js';
import {claimTask,assertTaskLease,finishTask} from '../services/payments/payment-sync-queue.js';
import {paymentSyncConfig} from '../config/payment-sync.js';

test('09.3 isolated PostgreSQL: durable inbox, recovery, lease fencing and reservation safety',async t=>{
 const {sql,env,db,db2}=await isolatedQaDatabase(t),crypt=security('ab'.repeat(32));
 const qa={...env,COMMERCE_MODE:'qa',PAYMENT_MODE:'disabled',ORDERS_ENABLED:true,FITTINGS_ENABLED:true,CONSULTATIONS_ENABLED:true,APP_URL:'https://localhost:3000',HOST:'127.0.0.1',
  YOOKASSA_SHOP_ID:'100500',YOOKASSA_SECRET_KEY:'mock-yookassa-09.2',YOOKASSA_CAPTURE_MODE:'single',PAYMENT_SYNC_ENABLED:'1',YOOKASSA_WEBHOOK_ENABLED:'1',PAYMENT_SYNC_CONCURRENCY:'2'};
 const [a]=await db.branch.findMany({where:{active:true},orderBy:{code:'asc'},take:2});
 const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'QA'}}),content='QA only';
 const consent=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content,contentHash:createHash('sha256').update(content).digest('hex'),status:'PUBLISHED',publishedAt:new Date()}});
 const model=await db.product.create({data:{name:'QA ring',slug:'qa-92',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const asset=await db.asset.create({data:{objectKey:'site/images/qa-92.webp',mimeType:'image/webp',sizeBytes:12n,checksum:'qa-92',access:'PUBLIC'}});
 await db.productMedia.create({data:{productId:model.id,assetId:asset.id,kind:'photo'}});
 const owner=await db.user.create({data:{email:'owner@example.test',emailKey:'owner@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'OWNER'}}}});
 const ownerSession=(await issueSession(db,crypt,owner.id,'ADMIN')).session;
 const fresh=id=>db.order.findUniqueOrThrow({where:{id}});
 const action=async(row,kind,data={})=>adminOrderOperation(db,ownerSession,row.id,kind,{operationId:randomUUID(),version:(await fresh(row.id)).version,...data},'qa92',crypt);
 async function fixture({method='SBP',price=10000n,shipping=false}={}){
  const stock=await db.item.create({data:{sku:randomUUID().toUpperCase(),productId:model.id,branchId:a.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:price}});
  const buyer=shipping?await db.user.create({data:{email:'shipping@example.test',emailKey:'shipping@example.test',passwordHash:'test',status:'ACTIVE',profile:{create:{}}},include:{profile:true}}):null;
  const session=(await issueSession(db,crypt,buyer?.id)).session;
  const list=await db.shoppingList.create({data:buyer?{customerId:buyer.profile.id}:{guestSessionId:session.id}});
  const line=await db.cartLine.create({data:{listId:list.id,itemId:stock.id}});
  const input={lineIds:[line.id],fulfillmentMethod:shipping?'SHIPPING':'PICKUP',...(!shipping&&{pickupBranch:a.publicSlug})};
  const quote=await checkoutQuote(db,session,input,crypt,qa);
  const payload={...input,quote:quote.quote,operationId:randomUUID(),firstName:'Тест',phone:'+79990000001',email:'qa@example.test',paymentMethod:method,consent:true,consentVersionId:consent.id,...(shipping&&{deliveryAddress:{region:'Тест',city:'Тест',postal:'000000',street:'Тест',house:'1'}})};
  const {row}=await createOrder(db,session,payload,crypt,'qa92',qa);
  assert.equal((await action(row,'CONFIRM',{lineId:row.items[0].id})).status,200);
  assert.equal((await action(row,'LOGISTICS_PLAN',{mode:shipping?'SPLIT_SHIPPING':'PICKUP',branchId:a.id})).status,200);
  return {row,stock,session};
 }
 const request=async(f)=>({operationId:randomUUID(),orderVersion:(await fresh(f.row.id)).version});
 const hold=f=>db.reservation.findUniqueOrThrow({where:{id:f.row.items[0].reservationId}});

 // No global fetch or real credentials: the HTTP simulator implements the same
 // key semantics as YooKassa and records every attempted call.
 const calls=[],external=new Map(),behavior=new Map();
 const realFetch=globalThis.fetch;
 t.mock.method(globalThis,'fetch',()=>{throw new Error('External network prohibited');});
 const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
 const mock=async(url,options)=>{
  if(options.method==='POST'){
   assert.equal(url,'https://api.yookassa.ru/v3/payments');const key=options.headers['Idempotence-Key'],body=JSON.parse(options.body),local=body.metadata.payment_id,scenario=behavior.get(local)||'pending';
   calls.push({kind:'POST',local,key,body:options.body});
   if(scenario==='auth')return response({description:'private'},401);
   const prior=external.get(key);
   if(prior)assert.equal(prior.body,options.body);
   const result=prior?.result??{id:randomUUID(),status:'pending',paid:false,test:true,amount:body.amount,recipient:{account_id:qa.YOOKASSA_SHOP_ID},metadata:body.metadata,payment_method:body.payment_method_data,confirmation:{type:'redirect',confirmation_url:'https://yoomoney.ru/checkout/opaque'}};
   if(!prior)external.set(key,{body:options.body,result});
   if(scenario==='lost'&&!prior)throw new Error('lost response');
   if(scenario==='mismatch')return response({...result,amount:{...result.amount,value:'999.00'}});
   if(scenario==='cancel')return response({...result,status:'canceled',paid:false});
   if(scenario==='wait')return response({...result,status:'waiting_for_capture',paid:true});
   if(scenario==='collision')return response({...result,id:[...external.values()][0].result.id});
   return response(result);
  }
  assert.equal(options.method,'GET');
  if(url.includes('?')){calls.push({kind:'LIST'});return response({type:'list',items:[...external.values()].map(v=>v.result).slice(0,10)});}
  const id=url.split('/').at(-1);calls.push({kind:'GET',id});
  const found=[...external.values()].find(x=>x.result.id===id);
  if(!found)return response({},404);
  const scenario=behavior.get(found.result.metadata.payment_id);
  if(scenario==='authget')return response({},401);
  if(scenario==='rateget')return new Response('{}',{status:429,headers:{'retry-after':'90'}});
  if(scenario==='serverget')return response({},500);
  if(scenario==='waitget')return response({...found.result,status:'waiting_for_capture',paid:true});
  if(scenario==='badget')return response({...found.result,status:'succeeded',paid:true,amount:{value:'999.00',currency:'RUB'}});
  if(scenario==='canceledget')return response({...found.result,status:'canceled',paid:false});
  return response({...found.result,status:'succeeded',paid:true});
 };

 const runtime=createPaymentSyncQa(db,qa,mock),other=createPaymentSyncQa(db2,qa,mock),service=runtime.service,cfg=paymentSyncConfig(qa);
 t.after(async()=>{await runtime.stop();await other.stop();});
 const create=async f=>service.create(db,f.session,f.row.id,await request(f),crypt);
 const notify=(id,status='succeeded')=>runtime.webhook.receive({type:'notification',event:'payment.'+status,object:{id,status}});
 const posts=()=>calls.filter(x=>x.kind==='POST').length;
 const f=await fixture(),p=await create(f);
 behavior.set(p.id,'lost');
 assert.equal((await service.submit(db,p.id,randomUUID())).status,'UNKNOWN');
 const ext=external.get(p.idempotencyKey).result.id;
 assert.equal(await db.paymentSyncJob.count({where:{paymentId:p.id}}),1);
 await Promise.all([notify(ext),notify(ext)]);
 const inbox=await db.paymentWebhookInbox.findFirstOrThrow({where:{providerPaymentId:ext}});
 assert.equal(inbox.receivedCount,2);assert.equal(inbox.status,'PENDING');
 const before=posts();
 await Promise.all([runtime.runOne(),other.runOne()]);
 const final=await db.payment.findUniqueOrThrow({where:{id:p.id}});
 assert.equal(final.status,'SUCCEEDED');assert.equal(final.providerPaymentId,ext);assert.equal(posts(),before);
 assert.equal((await hold(f)).paymentState,'SUCCEEDED');assert.equal((await fresh(f.row.id)).status,'CONFIRMED');
 // A late cancellation event is only a signal; API still confirms success.
 await notify(ext,'canceled');await runtime.tick();
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:p.id}})).status,'SUCCEEDED');
 // Missing notification is recovered through the read-only list and GET.
 const g=await fixture(),lost=await create(g);behavior.set(lost.id,'lost');
 await service.submit(db,lost.id,randomUUID());
 await db.paymentSyncJob.update({where:{paymentId:lost.id},data:{nextAttemptAt:new Date(0)}});
 const oldPosts=posts();await runtime.tick();assert.equal(posts(),oldPosts);
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:lost.id}})).status,'SUCCEEDED');
 // Expired lease can be claimed by another worker; the stale token cannot commit.
 const h=await fixture(),uncertain=await create(h);await service.submit(db,uncertain.id,randomUUID());behavior.set(uncertain.id,'badget');
 await db.paymentSyncJob.update({where:{paymentId:uncertain.id},data:{nextAttemptAt:new Date(0)}});
 const task=await claimTask(db,qa,qa.YOOKASSA_SHOP_ID,cfg,false);assert.equal(task.job.paymentId,uncertain.id);
 await db.paymentSyncJob.update({where:{paymentId:uncertain.id},data:{leaseUntil:new Date(0)}});
 await db.paymentSyncSlot.update({where:{id:task.slotId},data:{leaseUntil:new Date(0)}});
 const replacement=await claimTask(db2,qa,qa.YOOKASSA_SHOP_ID,cfg,false);assert.equal(replacement.job.paymentId,uncertain.id);assert.notEqual(replacement.token,task.token);
 await assert.rejects(db.$transaction(tx=>assertTaskLease(tx,task)),e=>e.providerCode==='LEASE_LOST');
 await assert.rejects(finishTask(db,qa,task,{status:'DONE'}),e=>e.providerCode==='LEASE_LOST');
 await finishTask(db2,qa,replacement,{status:'PENDING',delay:0});
 await runtime.tick();
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:uncertain.id}})).status,'UNKNOWN');
 assert.equal((await hold(h)).paymentState,'UNKNOWN');
 const job=await db.paymentSyncJob.findUniqueOrThrow({where:{paymentId:uncertain.id}});
 assert.equal(job.status,'MANUAL_REVIEW');assert.equal(job.manualReviewRequired,true);
 await assert.rejects(cancelOrder(db,h.row.id,h.session,null,randomUUID(),crypt,'qa93'),e=>e.status===409);
 // Unknown external ID never creates a local or provider payment.
 const count=await db.payment.count(),n=posts();await notify(randomUUID());await runtime.tick();
 assert.equal(await db.payment.count(),count);assert.equal(posts(),n);
 // A contradictory terminal result preserves the ledger and records an anomaly.
 behavior.set(p.id,'canceledget');
 await notify(ext,'waiting_for_capture');await runtime.tick();
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:p.id}})).status,'SUCCEEDED');
 assert.equal((await db.paymentWebhookInbox.findFirstOrThrow({where:{providerPaymentId:ext,eventType:'payment.waiting_for_capture'}})).status,'MANUAL_REVIEW');
 const capture=await fixture(),waiting=await create(capture);await service.submit(db,waiting.id,randomUUID());behavior.set(waiting.id,'waitget');
 await db.paymentSyncJob.update({where:{paymentId:waiting.id},data:{nextAttemptAt:new Date(0)}});
 await runtime.tick();assert.equal((await hold(capture)).paymentState,'UNKNOWN');
 assert.equal((await db.paymentSyncJob.findUniqueOrThrow({where:{paymentId:waiting.id}})).reviewReason,'UNEXPECTED_CAPTURE');
 const transient=await fixture(),transientPayment=await create(transient);await service.submit(db,transientPayment.id,randomUUID());behavior.set(transientPayment.id,'rateget');
 await db.paymentSyncJob.update({where:{paymentId:transientPayment.id},data:{nextAttemptAt:new Date(0)}});
 await runtime.tick();
 assert.equal((await db.paymentSyncSlot.findUniqueOrThrow({where:{id:0}})).blockReason,'RATE_LIMIT');
 assert.equal(await other.runOne(),false);assert.equal((await hold(transient)).paymentState,'PENDING');
 await db.paymentSyncSlot.update({where:{id:0},data:{blockedUntil:new Date(0)}});
 behavior.set(transientPayment.id,'serverget');
 await db.paymentSyncJob.update({where:{paymentId:transientPayment.id},data:{nextAttemptAt:new Date(0)}});
 await runtime.tick();
 assert.equal((await db.paymentSyncJob.findUniqueOrThrow({where:{paymentId:transientPayment.id}})).lastErrorCode,'PROVIDER_ERROR');
 assert.equal((await hold(transient)).paymentState,'PENDING');
 const authFixture=await fixture(),authPayment=await create(authFixture);await service.submit(db,authPayment.id,randomUUID());behavior.set(authPayment.id,'authget');
 await db.paymentSyncJob.update({where:{paymentId:authPayment.id},data:{nextAttemptAt:new Date(0)}});
 await runtime.tick();
 assert.equal((await db.paymentSyncSlot.findUniqueOrThrow({where:{id:0}})).blockReason,'AUTH_ERROR');
 assert.equal(await runtime.runOne(),false);assert.equal(await other.runOne(),false);
 assert.equal((await hold(authFixture)).paymentState,'PENDING');
 assert.notEqual(realFetch,globalThis.fetch);
});
