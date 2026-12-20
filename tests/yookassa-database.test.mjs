import {recordCheck} from '../services/financial/financial-reconciliation.service.js';
import {financeRead} from '../services/financial/financial-read.service.js';
import {createRefund,syncYooKassaRefund,queueRefundHint} from '../services/refund.service.js';
import {createYooKassaRefundProvider} from '../services/refunds/yookassa-refund-provider.js';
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
import {createYooKassaQaService,submitFakePayment} from '../services/payment.service.js';

test('09.2 isolated PostgreSQL: YooKassa identity, concurrent submission, recovery and immutable ledger',async t=>{
 const {sql,env,db,db2}=await isolatedQaDatabase(t),crypt=security('ab'.repeat(32));
 const qa={...env,COMMERCE_MODE:'qa',PAYMENT_MODE:'disabled',ORDERS_ENABLED:true,FITTINGS_ENABLED:true,CONSULTATIONS_ENABLED:true,APP_URL:'https://localhost:3000',HOST:'127.0.0.1',
  YOOKASSA_SHOP_ID:'100500',YOOKASSA_SECRET_KEY:'mock-yookassa-09.2',YOOKASSA_CAPTURE_MODE:'single'};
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
  assert.equal(options.method,'GET');const id=url.split('/').at(-1);calls.push({kind:'GET',id});
  const found=[...external.values()].find(x=>x.result.id===id);
  if(!found)return response({},404);
  return response({...found.result,status:'succeeded',paid:true});
 };
 assert.throws(()=>createYooKassaQaService({...qa,NODE_ENV:'production'},mock));
 assert.throws(()=>createYooKassaQaService({...qa,COMMERCE_MODE:'retail'},mock));
 // Change the database path, not the role name or password, which may contain the same text.
 const nonTestUrl=new URL(qa.TEST_DATABASE_URL);
 nonTestUrl.username='jewelry_market_test';
 nonTestUrl.pathname='/jewelry_market';
 assert.throws(()=>createYooKassaQaService({...qa,TEST_DATABASE_URL:nonTestUrl.href},mock),e=>e.status===503);
 assert.throws(()=>createYooKassaQaService({...qa,YOOKASSA_SECRET_KEY:'live_do_not_use'},mock));
 assert.throws(()=>createYooKassaQaService(qa,globalThis.fetch));
 const service=createYooKassaQaService(qa,mock);
 const create=(f,input,client=db)=>service.create(client,f.session,f.row.id,input,crypt);
 const countPosts=id=>calls.filter(c=>c.kind==='POST'&&c.local===id).length;

 const f=await fixture(),input=await request(f);
 const stranger=(await issueSession(db,crypt)).session;
 await assert.rejects(service.create(db,stranger,f.row.id,input,crypt),e=>e.status===404);
 await assert.rejects(create(f,{...input,amountKopecks:'1'}),e=>e.status===400);
 const [p,p2]=await Promise.all([create(f,input),create(f,input,db2)]);assert.equal(p.id,p2.id);
 assert.equal(p.providerPaymentId,null);assert.equal(p.providerTest,true);assert.equal(p.scenario,null);
 assert.equal(p.amountKopecks,10000n);assert.equal((await hold(f)).paymentState,'PENDING');
 await assert.rejects(create(f,await request(f)),e=>e.status===409);
 await assert.rejects(submitFakePayment(db,p.id,randomUUID(),{...qa,PAYMENT_MODE:'fake'}),e=>e.status===409);
 await assert.rejects(db.payment.update({where:{id:p.id},data:{providerPaymentId:randomUUID(),version:{increment:1}}}));
 const op=randomUUID();
 const results=await Promise.all([service.submit(db,p.id,op),service.submit(db2,p.id,randomUUID())]);
 assert.ok(results.some(x=>x.status==='PENDING'));assert.equal(countPosts(p.id),1);
 const pending=await db.payment.findUniqueOrThrow({where:{id:p.id}});assert.equal(pending.status,'PENDING');
 assert.equal(pending.providerPaymentId,external.get(p.idempotencyKey).result.id);assert.ok(pending.confirmationUrl);
 await assert.rejects(db.payment.update({where:{id:p.id},data:{providerRequest:{fake:true},version:{increment:1}}}));
 await assert.rejects(db.payment.update({where:{id:p.id},data:{providerPaymentId:randomUUID(),version:{increment:1}}}));
 // Even if a command is supplied, PostgreSQL refuses evidence for a different order.
 await assert.rejects(db.$transaction(async tx=>{
  const id=randomUUID();await tx.paymentCommand.create({data:{id,paymentId:p.id,action:'OBSERVE',fingerprint:'a'.repeat(64),resultVersion:pending.version+1,resultStatus:'SUCCEEDED'}});
  await tx.paymentEvent.create({data:{paymentId:p.id,commandId:id,version:pending.version+1,previousStatus:'PENDING',status:'SUCCEEDED',source:'PROVIDER',reason:'PROVIDER_RESULT',providerEventId:'forged',observedProviderId:pending.providerPaymentId,observedShopId:pending.shopId,observedStatus:'SUCCEEDED',observedAmountKopecks:pending.amountKopecks,observedCurrency:'RUB',observedLocalPaymentId:p.id,observedOrderId:randomUUID(),observedProviderStatus:'succeeded',observedTest:true,observedPaid:true}});
 }));
 const paid=await service.recover(db,p.id,randomUUID());assert.equal(paid.status,'SUCCEEDED');
 assert.equal((await hold(f)).paymentState,'SUCCEEDED');assert.equal((await fresh(f.row.id)).status,'CONFIRMED');
 assert.equal((await db.item.findUniqueOrThrow({where:{id:f.stock.id}})).status,'AT_BRANCH');
 const before=calls.length;await service.recover(db2,p.id,randomUUID());assert.equal(calls.length,before);
 const ownerActor=await db.employee.findFirstOrThrow({where:{userId:owner.id}});
 const local=await db.payment.findUniqueOrThrow({where:{id:p.id}});
 const observed={kind:'PAYMENT',provider:'YOOKASSA',mode:'TEST',shopId:local.shopId,paymentId:local.id,externalId:local.providerPaymentId,status:'SUCCEEDED',currency:'RUB',amountKopecks:10000n};
 const bad=await recordCheck(db,ownerSession,qa,{paymentId:p.id,operationId:randomUUID()},{sourceVersion:local.version,refundVersions:{},complete:true,items:[{...observed,amountKopecks:10001n}]});
 assert.ok(bad.event.foundCodes.includes('PROVIDER_AMOUNT_MISMATCH'));
 const good=await recordCheck(db,ownerSession,qa,{paymentId:p.id,operationId:randomUUID()},{sourceVersion:local.version,refundVersions:{},complete:true,items:[observed]});
 assert.equal(good.event.foundCodes.includes('PROVIDER_AMOUNT_MISMATCH'),false);
 const discrepancy=await db.financialDiscrepancy.findUniqueOrThrow({where:{paymentId_code:{paymentId:p.id,code:'PROVIDER_AMOUNT_MISMATCH'}}});
 assert.equal((await db.financialDiscrepancyEvent.findFirstOrThrow({where:{discrepancyId:discrepancy.id},orderBy:{version:'desc'}})).status,'RESOLVED');
 assert.equal(calls.length,before);
 assert.equal((await financeRead(db,ownerActor,{mode:'TEST',page:1,limit:30})).totals[0].paid,'10000');


 const g=await fixture(),lost=await create(g,await request(g));behavior.set(lost.id,'lost');
 assert.equal((await service.submit(db,lost.id,randomUUID())).status,'UNKNOWN');assert.equal(countPosts(lost.id),1);
 assert.equal((await hold(g)).paymentState,'UNKNOWN');
 await delay(1100);
 await Promise.all([service.recover(db,lost.id,randomUUID()),service.recover(db2,lost.id,randomUUID())]);
 assert.equal(countPosts(lost.id),2);
 const lostCalls=calls.filter(c=>c.local===lost.id);assert.equal(lostCalls[0].key,lostCalls[1].key);assert.equal(lostCalls[0].body,lostCalls[1].body);
 const recovered=await db.payment.findUniqueOrThrow({where:{id:lost.id}});assert.ok(recovered.providerPaymentId);assert.ok(['PENDING','SUCCEEDED'].includes(recovered.status));
 assert.equal(await db.paymentCommand.count({where:{paymentId:lost.id,action:'RETRY_SUBMIT'}}),1);

 for(const scenario of ['mismatch','auth','wait','collision']){
  const h=await fixture(),attempt=await create(h,await request(h));behavior.set(attempt.id,scenario);
  const observed=await service.submit(db,attempt.id,randomUUID());assert.equal(observed.status,'UNKNOWN');
  assert.equal(observed.providerPaymentId,scenario==='wait'?external.get(attempt.idempotencyKey).result.id:null);
  assert.equal((await hold(h)).paymentState,'UNKNOWN');await assert.rejects(create(h,await request(h)),e=>e.status===409);
  if(scenario==='auth'){
   await assert.rejects(cancelOrder(db,h.row.id,h.session,null,randomUUID(),crypt,'qa92'),e=>e.status===409);
   await delay(1100);assert.equal((await service.recover(db,attempt.id,randomUUID())).status,'UNKNOWN');assert.equal(countPosts(attempt.id),1);
  }
 }
 const limit=await fixture(),limitAttempt=await create(limit,await request(limit));behavior.set(limitAttempt.id,'auth');
 assert.equal((await service.submit(db,limitAttempt.id,randomUUID())).status,'UNKNOWN');
 await delay(1100);await service.recover(db,limitAttempt.id,randomUUID());
 await delay(2100);await service.recover(db,limitAttempt.id,randomUUID());
 await service.recover(db,limitAttempt.id,randomUUID());
 assert.equal(countPosts(limitAttempt.id),3);
 assert.equal(await db.paymentCommand.count({where:{paymentId:limitAttempt.id,action:'RETRY_SUBMIT'}}),2);
 assert.equal((await hold(limit)).paymentState,'UNKNOWN');
 const d=await fixture(),decline=await create(d,await request(d));behavior.set(decline.id,'cancel');
 assert.equal((await service.submit(db,decline.id,randomUUID())).status,'CANCELLED');
 assert.equal((await hold(d)).paymentState,'CONFIRMED_UNPAID');
 const next=await create(d,await request(d));assert.equal(next.attempt,2);assert.notEqual(next.idempotencyKey,decline.idempotencyKey);
 const shipping=await fixture({shipping:true});
 await assert.rejects(create(shipping,await request(shipping)),e=>e.status===409);
 await db.deliverySettings.update({where:{id:1},data:{carriers:['Тестовый перевозчик'],version:{increment:1}}});
 assert.equal((await action(shipping.row,'DELIVERY_QUOTE',{shipments:[{branchId:a.id,carrierName:'Тестовый перевозчик',shippingMethod:'Тест',deliveryKopecks:'150',expectedDeliveryFrom:new Date(Date.now()+86400000).toISOString(),expectedDeliveryTo:new Date(Date.now()+172800000).toISOString()}]})).status,200);
 const plan=await db.orderLogistics.findUniqueOrThrow({where:{orderId:shipping.row.id},include:{quotes:true}}),quote=plan.quotes[0];
 await assert.rejects(create(shipping,await request(shipping)),e=>e.status===409);
 await decideDelivery(db,shipping.row.id,shipping.session,null,{operationId:randomUUID(),quoteId:quote.id,accepted:true},crypt,'qa92');
 const shippingPayment=await create(shipping,await request(shipping));
 assert.equal(shippingPayment.amountKopecks,10150n);assert.equal(shippingPayment.providerRequest.amount.value,'101.50');
 assert.equal(shippingPayment.deliveryQuoteId,quote.id);
 const over=await fixture({method:'CARD_ONLINE',price:35000001n});
 await assert.rejects(create(over,await request(over)),e=>e.status===409);
 assert.equal(await db.payment.count({where:{orderId:over.row.id}}),0);
 assert.equal(await db.paymentEvent.count({where:{paymentId:p.id}}),paid.version);
 assert.equal(await db.paymentItem.count({where:{paymentId:p.id}}),1);
 // SQL keeps the QA-only provider boundary and the original financial snapshots.
 await assert.rejects(sql.query('UPDATE "Payment" SET "providerTest"=false WHERE id=$1',[p.id]));
 assert.notEqual(realFetch,globalThis.fetch);
 // Stage 09.6: internal fake HTTP only, never wired into the public app.
 const refundEnv={...qa,REFUNDS_ENABLED:'1'},line=await db.paymentItem.findFirstOrThrow({where:{paymentId:p.id}});
 let refundPosts=0,refundGets=0,lose=false,rawRefund;
 const adapter=createYooKassaRefundProvider({test:true,shopId:qa.YOOKASSA_SHOP_ID,secretKey:'mock-yookassa-09.6',timeoutMs:1000},async(url,options)=>{
  if(options.method==='POST'){
   refundPosts++;const body=JSON.parse(options.body);rawRefund={id:randomUUID(),payment_id:body.payment_id,amount:body.amount,status:'pending'};
   if(lose)throw Error('lost refund response');return response(rawRefund);
  }
  refundGets++;assert.equal(url,'https://api.yookassa.ru/v3/refunds/'+rawRefund.id);return response({...rawRefund,status:'succeeded'});
 });
 const refundData=amount=>({operationId:randomUUID(),paymentId:p.id,reason:'QA',items:[{paymentItemId:line.id,amountKopecks:amount}]});
 const r1=refundData('3000');
 assert.equal((await createRefund(db,ownerSession,f.row.id,r1,'qa96',refundEnv)).status,409);
 assert.equal((await createRefund(db,ownerSession,f.row.id,r1,'qa96',refundEnv,adapter)).status,200);
 const sync=(r,client=db)=>syncYooKassaRefund(client,ownerSession,f.row.id,r.operationId,adapter,refundEnv);
 await Promise.all([sync(r1),sync(r1,db2)]);
 assert.equal(refundPosts,1);
 await queueRefundHint(db,ownerSession,f.row.id,r1.operationId,'refund.succeeded',refundEnv);
 await queueRefundHint(db,ownerSession,f.row.id,r1.operationId,'refund.succeeded',refundEnv);
 assert.equal(await db.refundWebhookInbox.count(),1);
 assert.equal((await sync(r1)).result.status,'SUCCEEDED');assert.equal(refundGets,1);
 await sync(r1);assert.equal(refundGets,1);
 assert.equal(await db.refundEvent.count({where:{refundId:r1.operationId,status:'SUCCEEDED'}}),1);
 lose=true;const r2=refundData('7000');assert.equal((await createRefund(db,ownerSession,f.row.id,r2,'qa96',refundEnv,adapter)).status,200);
 assert.equal((await sync(r2)).result.status,'UNKNOWN');await sync(r2);assert.equal(refundPosts,2);
 assert.equal((await createRefund(db,ownerSession,f.row.id,refundData('1'),'qa96',refundEnv,adapter)).status,409);
 assert.equal((await hold(f)).paymentState,'SUCCEEDED');

});
