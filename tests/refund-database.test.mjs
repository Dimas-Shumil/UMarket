import {createApp} from '../app.js';
import {adminRoutes} from '../routes/admin.routes.js';
import {createFiscalOperation} from '../services/fiscalization/fiscalization.service.js';
import {createFiscalWorker} from '../services/fiscalization/fiscal-sync-worker.js';
import {recordCheck,reviewIssue} from '../services/financial/financial-reconciliation.service.js';
import {financeRead} from '../services/financial/financial-read.service.js';
import {createRefund,advanceFakeRefund} from '../services/refund.service.js';
import {normalizeInput,providerRequest} from '../services/refunds/refund-policy.js';
import {paidOrderOperation} from '../services/fulfillment/fulfillment.service.js';
import {accountPurchase,listAccount} from '../services/account.service.js';
import {claimCookie} from '../services/account-claim.service.js';
import {changeTransfer} from '../services/transfer.service.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {createOrder,cancelOrder,decideDelivery,expireOrder,getOrder,orderDto} from '../services/order.service.js';
import {adminOrderOperation} from '../services/admin-order.service.js';
import {guestSecret,pickupCode} from '../services/order-access.service.js';
import {createPaymentAttempt,submitFakePayment,recoverFakePayment,createAdminPaymentAttempt} from '../services/payment.service.js';

test('09.6 isolated PostgreSQL: refund limits, concurrency, immutable history, QA and fulfillment',async t=>{
 const {sql,env,db,db2}=await isolatedQaDatabase(t),crypt=security('ab'.repeat(32));
 const qa={...env,COMMERCE_MODE:'qa',PAYMENT_MODE:'fake',PAID_FULFILLMENT_ENABLED:'1',REFUNDS_ENABLED:'1',ORDERS_ENABLED:true,FITTINGS_ENABLED:true,CONSULTATIONS_ENABLED:true,APP_URL:'http://127.0.0.1:3000',HOST:'127.0.0.1'};
 const [a,b]=await db.branch.findMany({where:{active:true},orderBy:{code:'asc'},take:2});
 const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'QA'}}),content='QA only';
 const consent=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content,contentHash:createHash('sha256').update(content).digest('hex'),status:'PUBLISHED',publishedAt:new Date()}});
 const model=await db.product.create({data:{name:'QA ring',slug:'qa-91',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const asset=await db.asset.create({data:{objectKey:'site/images/qa-91.webp',mimeType:'image/webp',sizeBytes:12n,checksum:'qa-91',access:'PUBLIC'}});
 await db.productMedia.create({data:{productId:model.id,assetId:asset.id,kind:'photo'}});
 const item=(branch=a)=>db.item.create({data:{sku:randomUUID().toUpperCase(),productId:model.id,branchId:branch.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 const owner=await db.user.create({data:{email:'owner@example.test',emailKey:'owner@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'OWNER'}}}});
 const ownerIssued=await issueSession(db,crypt,owner.id,'ADMIN'),ownerSession=ownerIssued.session;
 const fresh=id=>db.order.findUniqueOrThrow({where:{id}});
 const action=async(row,kind,data={})=>adminOrderOperation(db,ownerSession,row.id,kind,{operationId:randomUUID(),version:(await fresh(row.id)).version,...data},'qa91',crypt);
 async function fixture({shipping=false,userId=null,method='SBP',prepare=true,branches=[a],mode='SPLIT_SHIPPING'}={}){
  const stocks=[];for(const branch of branches)stocks.push(await item(branch));const stock=stocks[0],issued=await issueSession(db,crypt,userId),session=issued.session;
  const list=await db.shoppingList.create({data:userId?{customerId:(await db.customerProfile.findUniqueOrThrow({where:{userId}})).id}:{guestSessionId:session.id}});
  const lines=[];for(const it of stocks)lines.push(await db.cartLine.create({data:{listId:list.id,itemId:it.id}}));
  const input={lineIds:lines.map(l=>l.id),fulfillmentMethod:shipping?'SHIPPING':'PICKUP',...(!shipping&&{pickupBranch:a.publicSlug})};
  const quote=await checkoutQuote(db,session,input,crypt,qa);
  const payload={...input,quote:quote.quote,operationId:randomUUID(),firstName:'Тест',phone:'+79990000001',email:'qa@example.test',paymentMethod:method,consent:true,consentVersionId:consent.id,...(shipping&&{deliveryAddress:{region:'Тест',city:'Тест',postal:'000000',street:'Тест',house:'1'}})};
  const {row}=await createOrder(db,session,payload,crypt,'qa91',qa);
  if(prepare){for(const l of row.items)assert.equal((await action(row,'CONFIRM',{lineId:l.id})).status,200);assert.equal((await action(row,'LOGISTICS_PLAN',{mode:shipping?mode:'PICKUP',branchId:a.id,expectedArrivalAt:new Date(Date.now()+3600000).toISOString()})).status,200);}
  return {row,stock,stocks,session,payload};
 }
 const request=async(f,scenario)=>({operationId:randomUUID(),orderVersion:(await fresh(f.row.id)).version,scenario});
 const create=(f,input,client=db)=>createPaymentAttempt(client,f.session,f.row.id,input,crypt,qa);
 const hold=f=>db.reservation.findUniqueOrThrow({where:{id:f.row.items[0].reservationId}});

 const proceed=(f,input,client=db,session=ownerSession,context=qa)=>paidOrderOperation(client,session,f.row.id,input,'qa95',crypt,context);
 const cmd=async(f,action,extra={})=>({operationId:randomUUID(),version:(await fresh(f.row.id)).version,action,...extra});
 const next=async(f,action,extra={})=>{const out=await proceed(f,await cmd(f,action,extra));assert.equal(out.status,200,JSON.stringify(out));};
 const pay=async f=>{const p=await create(f,await request(f,'success'));assert.equal((await submitFakePayment(db,p.id,randomUUID(),qa)).status,'SUCCEEDED');return p;};
 const f=await fixture(),p=await pay(f),payment=await db.payment.findUniqueOrThrow({where:{id:p.id},include:{items:true}});
 const pi=payment.items[0],employee=await db.employee.findFirstOrThrow({where:{userId:owner.id}});
 // 09.7: concurrent idempotent audit and exact confirmed amount, without writes to money history.
 const before=await db.payment.findUniqueOrThrow({where:{id:p.id}});
 const checkInput={paymentId:p.id,operationId:randomUUID()};
 const audits=await Promise.all([recordCheck(db,ownerSession,qa,checkInput),recordCheck(db2,ownerSession,qa,checkInput)]);
 assert.equal(audits[0].id,audits[1].id);
 assert.equal(await db.financialReconciliationRun.count(),1);
 assert.deepEqual(await db.payment.findUniqueOrThrow({where:{id:p.id}}),before);
 assert.equal((await financeRead(db,employee,{mode:'TEST',page:1,limit:30})).totals[0].paid,'10000');
 await assert.rejects(db.financialReconciliationRun.update({where:{id:checkInput.operationId},data:{sourceVersion:99}}));
 await assert.rejects(db.financialReconciliationRun.delete({where:{id:checkInput.operationId}}));
 await assert.rejects(reviewIssue(db,ownerSession,qa,{id:randomUUID(),operationId:randomUUID(),status:'RESOLVED',version:1}));

 const data=(amount,operationId=randomUUID())=>({operationId,paymentId:p.id,reason:'QA refund',items:[{paymentItemId:pi.id,amountKopecks:String(amount)}]});
 const make=(input,client=db,context=qa,session=ownerSession)=>createRefund(client,session,f.row.id,input,'qa96',context);
 const advance=(refundId,scenario,operationId=randomUUID())=>advanceFakeRefund(db,ownerSession,f.row.id,refundId,{operationId,scenario},'qa96',qa);
 await assert.rejects(make(data(1),db,{...qa,REFUNDS_ENABLED:'0'}),e=>e.status===503);
 const manager=await db.user.create({data:{email:'manager@example.test',emailKey:'manager@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'MANAGER'}}}});
 const managerIssued=await issueSession(db,crypt,manager.id,'ADMIN'),managerSession=managerIssued.session;
 const managerActor=await db.employee.findFirstOrThrow({where:{userId:manager.id}});
 assert.deepEqual((await financeRead(db,managerActor,{mode:'TEST',page:1,limit:30})).rows,[]);
 await db.employeeBranch.create({data:{employeeId:managerActor.id,branchId:a.id}});
 assert.equal((await financeRead(db,managerActor,{mode:'TEST',page:1,limit:30})).totals[0].paid,'10000');
 await assert.rejects(financeRead(db,managerActor,{mode:'TEST',page:1,limit:30,branchId:b.id}),e=>e.status===403);
 await assert.rejects(recordCheck(db,managerSession,qa,{paymentId:p.id,operationId:randomUUID()}),e=>e.status===403);


 // Run the real Express application with the real session/RBAC/CSRF middleware
 // against this test schema. Only loopback HTTP; no provider transport.
 const app=createApp({env:{...qa,LOG_LEVEL:'silent'},probe:async()=>true,admin:adminRoutes(db,crypt,qa)});
 const server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.once('error',reject);});
 try{
  const http=async(path,status,{issued,body,csrf=true,origin=qa.APP_URL}={})=>{
   const headers={origin,...(issued&&{cookie:'um_admin_session='+issued.token}),...(issued&&csrf&&{'x-csrf-token':crypt.digest('csrf',issued.session.tokenDigest)}),...(body&&{'content-type':'application/json'})};
   const r=await fetch('http://127.0.0.1:'+server.address().port+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,redirect:'manual',signal:AbortSignal.timeout(10000)});
   assert.equal(r.status,status,'QA finance HTTP status');
   const raw=await r.text();
   for(const secret of [ownerIssued.token,managerIssued.token,'providerRequest','secretKey','passwordHash','qa@example.test'])assert.ok(!raw.includes(secret),'QA response leaked a restricted field');
   return raw?JSON.parse(raw):null;
  };
  const path='/api/admin/finances',mutation={paymentId:p.id,operationId:randomUUID()};
  await http(path,401);
  assert.equal((await http(path,200,{issued:ownerIssued})).totals[0].paid,'10000');
  await http(path+'?branchId='+b.id,403,{issued:managerIssued});
  await http(path+'/history',403,{issued:managerIssued});
  await http(path+'/payments/'+p.id,403,{issued:managerIssued});
  await http(path+'/payments/'+randomUUID(),404,{issued:ownerIssued});
  await http(path+'/reconcile',403,{issued:ownerIssued,body:mutation,csrf:false});
  await http(path+'/reconcile',403,{issued:ownerIssued,body:mutation,origin:'https://example.test'});
  await http(path+'/reconcile',403,{issued:managerIssued,body:mutation});
  await http(path+'/reconcile',400,{issued:ownerIssued,body:{...mutation,offlineSnapshot:{}}});
  assert.equal(await db.financialReconciliationRun.count(),1);
  const a1=await http(path+'/reconcile',200,{issued:ownerIssued,body:mutation});
  assert.equal((await http(path+'/reconcile',200,{issued:ownerIssued,body:mutation})).id,a1.id);
  assert.equal(await db.financialReconciliationRun.count(),2);
  const refundPath='/api/admin/orders/'+f.row.id+'/refunds';
  await http(refundPath,403,{issued:managerIssued,body:data(1)});
  await http(refundPath,403,{issued:ownerIssued,body:data(1),csrf:false});
  await http(refundPath,400,{issued:ownerIssued,body:{...data(1),currency:'USD'}});
  const foreign=await fixture();
  await http('/api/admin/orders/'+foreign.row.id+'/refunds',409,{issued:ownerIssued,body:data(1)});
  await http(refundPath,409,{issued:ownerIssued,body:{...data(1),items:[{paymentItemId:randomUUID(),amountKopecks:'1'}]}});
  assert.equal(await db.refund.count(),0);
 }finally{await new Promise((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();});}
 await assert.rejects(make(data(1),db,qa,managerSession),e=>e.status===403);
 assert.equal((await make(data(10001))).status,409);
 const first=data(6000),second=data(6000);
 const results=await Promise.all([make(first),make(second,db2)]);
 assert.equal(results.filter(x=>x.status===200).length,1);assert.equal(results.filter(x=>x.status===409).length,1);
 const selected=results[0].status===200?first:second,id=selected.operationId;
 assert.equal((await make(selected)).status,200);
 assert.equal((await make({...selected,reason:'changed'})).status,409);
 assert.equal((await proceed(f,await cmd(f,'PICKUP_PROCESS'))).status,409);
 const paidEvent=await db.paymentEvent.findFirstOrThrow({where:{paymentId:p.id,status:'SUCCEEDED'}});
 await assert.rejects(db.fulfillmentEvent.create({data:{id:randomUUID(),orderId:f.row.id,paymentId:p.id,paymentEventId:paidEvent.id,employeeId:employee.id,branchId:a.id,orderVersion:(await fresh(f.row.id)).version+1,action:'PICKUP_PROCESS',fingerprint:'a'.repeat(64),createdAt:new Date()}}));
 await assert.rejects(db.refundSyncJob.delete({where:{refundId:id}}));

 const step=randomUUID();assert.equal((await advance(id,'success',step)).result.status,'SUBMITTING');
 assert.equal((await advance(id,'success',step)).result.status,'SUBMITTING');
 assert.equal((await advance(id,'unknown')).result.status,'UNKNOWN');
 const observed=await recordCheck(db,ownerSession,qa,{paymentId:p.id,operationId:randomUUID()});
 assert.ok(observed.event.foundCodes.includes('REFUND_UNKNOWN'));
 const issue=await db.financialDiscrepancy.findUniqueOrThrow({where:{paymentId_code:{paymentId:p.id,code:'REFUND_UNKNOWN'}}});
 const review={id:issue.id,operationId:randomUUID(),status:'ACKNOWLEDGED',version:1,comment:'QA'};
 const reviewed=await reviewIssue(db,ownerSession,qa,review);
 assert.equal((await reviewIssue(db,ownerSession,qa,review)).id,reviewed.id);
 await assert.rejects(reviewIssue(db,ownerSession,qa,{...review,operationId:randomUUID(),status:'RESOLVED',version:2}));
 const reserved=(await financeRead(db,employee,{mode:'TEST',page:1,limit:30})).totals[0];
 assert.equal(reserved.reserved,'6000');assert.equal(reserved.net,'10000');

 assert.equal((await make(data(4001))).status,409);
 assert.equal((await hold(f)).status,'ACTIVE');assert.equal((await hold(f)).paymentState,'SUCCEEDED');
 assert.equal((await advance(id,'cancel')).result.status,'CANCELLED');
 await recordCheck(db,ownerSession,qa,{paymentId:p.id,operationId:randomUUID()});
 const resolved=await db.financialDiscrepancyEvent.findFirstOrThrow({where:{discrepancyId:issue.id},orderBy:{version:'desc'}});
 assert.equal(resolved.status,'RESOLVED');assert.equal(resolved.version,3);

 assert.equal((await advance(id,'success')).result.status,'CANCELLED');
 // Direct SQL/Prisma writes cannot bypass financial invariants.
 const x=normalizeInput(data(10001));
 await assert.rejects(db.$transaction(async tx=>{
  await tx.refund.create({data:{id:x.operationId,paymentId:p.id,employeeId:employee.id,amountKopecks:x.amountKopecks,currency:'RUB',reason:x.reason,fingerprint:x.fingerprint,providerRequest:providerRequest(payment,x.amountKopecks)}});
  await tx.refundItem.create({data:{id:randomUUID(),refundId:x.operationId,...x.items[0]}});
  await tx.refundCommand.create({data:{id:x.operationId,refundId:x.operationId,action:'CREATE',fingerprint:x.fingerprint}});
  await tx.refundEvent.create({data:{id:randomUUID(),refundId:x.operationId,commandId:x.operationId,version:1,status:'CREATED',reason:'QA'}});
  await tx.refundSyncJob.create({data:{refundId:x.operationId}});
 },{isolationLevel:'ReadCommitted'}));
 assert.equal(await db.refund.count({where:{id:x.operationId}}),0);
 await assert.rejects(db.refund.delete({where:{id}}));
 await assert.rejects(db.refundItem.updateMany({where:{refundId:id},data:{amountKopecks:1n}}));
 await assert.rejects(db.refundEvent.deleteMany({where:{refundId:id}}));
 // After confirmed cancellation, fulfillment can proceed normally.
 await next(f,'PICKUP_PROCESS');await next(f,'PICKUP_READY');await next(f,'PICKUP_HANDED_OVER',{confirmationCode:pickupCode(crypt,f.row.id)});
 const sale=await db.offlineSale.findUniqueOrThrow({where:{itemId:f.stock.id}});
 const part=data(4000);assert.equal((await make(part)).status,200);await advance(part.operationId,'success');assert.equal((await advance(part.operationId,'success')).result.status,'SUCCEEDED');assert.equal((await make(data(6001))).status,409);
 const full=data(6000);assert.equal((await make(full)).status,200);
 await advance(full.operationId,'success');assert.equal((await advance(full.operationId,'success')).result.status,'SUCCEEDED');
 assert.equal((await make(data(1))).status,409);
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:p.id}})).status,'SUCCEEDED');
 assert.equal((await db.item.findUniqueOrThrow({where:{id:f.stock.id}})).status,'SOLD');
 assert.equal((await db.offlineSale.findUniqueOrThrow({where:{id:sale.id}})).priceKopecks,10000n);
 assert.equal(await db.fulfillmentItem.count({where:{paymentItemId:pi.id}}),1);
 assert.equal(await db.refundEvent.count({where:{refundId:full.operationId,status:'SUCCEEDED'}}),1);
 assert.equal(await db.refundEvent.count({where:{refundId:part.operationId,status:'SUCCEEDED'}}),1);
 const summary=(await financeRead(db,employee,{mode:'TEST',page:1,limit:30})).totals[0];
 assert.equal(summary.paid,'10000');assert.equal(summary.returned,'10000');assert.equal(summary.net,'0');assert.equal(summary.fulfilled,'10000');assert.equal(summary.reserved,'0');

 assert.equal(await db.fiscalOperation.count({where:{paymentId:p.id}}),0);
 // One and the same payment now crosses mock fiscalization, fulfillment,
 // refund and financial audit. The mock receipt remains the original payment
 // receipt, not a real refund receipt (09.4B remains disabled).
 const fiscal={...qa,FISCALIZATION_ENABLED:'1',FISCALIZATION_MODE:'mock',FISCAL_SYNC_ENABLED:'1'};
 const op=await createFiscalOperation(db,fiscal,p.id);
 const worker=createFiscalWorker(db,fiscal);
 try{await worker.runOne();}finally{await worker.stop();}
 assert.equal((await db.fiscalOperation.findUniqueOrThrow({where:{id:op.id}})).status,'SUCCEEDED');
 assert.equal(op.amountKopecks,10000n);
 assert.equal((await createFiscalOperation(db2,fiscal,p.id)).id,op.id);
 assert.equal(await db.fiscalOperation.count({where:{paymentId:p.id}}),1);
 const finalCheck=await recordCheck(db,ownerSession,qa,{paymentId:p.id,operationId:randomUUID()});
 assert.deepEqual(finalCheck.event.foundCodes,[]);
 await assert.rejects(sql.query('TRUNCATE "FinancialReconciliationEvent"'),e=>e.code==='23514');
 assert.equal(await db.offlineSale.count({where:{itemId:f.stock.id}}),1);
 const buyer=await db.user.create({data:{email:'qa@example.test',emailKey:'qa@example.test',passwordHash:'test',status:'ACTIVE',emailVerifiedAt:new Date(),profile:{create:{}}},include:{profile:true}});
 await claimCookie(db,(await issueSession(db,crypt,buyer.id)).session,f.row.id,guestSecret(crypt,f.row.id),crypt);
 assert.equal((await accountPurchase(db,buyer.profile.id,sale.id)).id,sale.id);

 // Competing pre-fulfillment refund and preparation: the final handover must
 // be blocked once the refund wins, regardless of earlier preparation.
 const g=await fixture(),gp=await pay(g),gpi=await db.paymentItem.findFirstOrThrow({where:{paymentId:gp.id}});
 const gr={operationId:randomUUID(),paymentId:gp.id,reason:'QA race',items:[{paymentItemId:gpi.id,amountKopecks:'10000'}]};
 await Promise.all([createRefund(db,ownerSession,g.row.id,gr,'qa96',qa),proceed(g,await cmd(g,'PICKUP_PROCESS'),db2)]);
 assert.equal(await db.refund.count({where:{id:gr.operationId}}),1);
 assert.equal((await hold(g)).status,'ACTIVE');
 assert.equal(await db.offlineSale.count({where:{itemId:g.stock.id}}),0);
 // Recover a lost payment response through a second client, then reconcile.
 const h=await fixture(),hp=await create(h,await request(h,'lost_response'));
 assert.equal((await submitFakePayment(db,hp.id,randomUUID(),qa)).status,'UNKNOWN');
 const unknown=await recordCheck(db,ownerSession,qa,{paymentId:hp.id,operationId:randomUUID()});
 assert.ok(unknown.event.foundCodes.includes('PAYMENT_UNKNOWN'));
 assert.equal((await hold(h)).status,'ACTIVE');
 assert.equal((await recoverFakePayment(db2,hp.id,randomUUID(),qa)).status,'SUCCEEDED');
 const recovered=await recordCheck(db,ownerSession,qa,{paymentId:hp.id,operationId:randomUUID()});
 assert.ok(!recovered.event.foundCodes.includes('PAYMENT_UNKNOWN'));
 assert.equal(await db.paymentEvent.count({where:{paymentId:hp.id,status:'SUCCEEDED'}}),1);
 const hpi=await db.paymentItem.findFirstOrThrow({where:{paymentId:hp.id}});
 const fullBefore={operationId:randomUUID(),paymentId:hp.id,reason:'QA full',items:[{paymentItemId:hpi.id,amountKopecks:'10000'}]};
 assert.equal((await createRefund(db,ownerSession,h.row.id,fullBefore,'qa98',qa)).status,200);
 for(let i=0;i<2;i++)await advanceFakeRefund(db2,ownerSession,h.row.id,fullBefore.operationId,{operationId:randomUUID(),scenario:'success'},'qa98',qa);
 assert.equal(await db.refundEvent.count({where:{refundId:fullBefore.operationId,status:'SUCCEEDED'}}),1);
 assert.equal((await hold(h)).status,'ACTIVE');
 assert.equal(await db.offlineSale.count({where:{itemId:h.stock.id}}),0);
 assert.equal((await proceed(h,await cmd(h,'PICKUP_PROCESS'))).status,409);

 await db.deliverySettings.update({where:{id:1},data:{carriers:['Тестовый перевозчик'],version:{increment:1}}});
 const split=await fixture({shipping:true,branches:[a,b]});
 assert.equal((await action(split.row,'DELIVERY_QUOTE',{shipments:[a,b].map(branch=>({branchId:branch.id,carrierName:'Тестовый перевозчик',shippingMethod:'Тест',deliveryKopecks:'100',expectedDeliveryFrom:new Date(Date.now()+86400000).toISOString(),expectedDeliveryTo:new Date(Date.now()+172800000).toISOString()}))})).status,200);
 const plan=await db.orderLogistics.findUniqueOrThrow({where:{orderId:split.row.id},include:{quotes:{include:{shipments:true}}}}),quote=plan.quotes[0];
 await decideDelivery(db,split.row.id,split.session,null,{operationId:randomUUID(),quoteId:quote.id,accepted:true},crypt,'qa98');
 const sp=await pay(split),shipmentId=quote.shipments[0].id;
 await next(split,'SHIPMENT_PREPARING',{shipmentId});await next(split,'SHIPMENT_READY',{shipmentId});await next(split,'SHIPMENT_DISPATCHED',{shipmentId,trackingNumber:'QA-'+shipmentId});await next(split,'SHIPMENT_DELIVERED',{shipmentId,evidence:'QA'});
 const splitItems=await db.paymentItem.findMany({where:{paymentId:sp.id}}),fulfilled=await db.fulfillmentItem.findFirstOrThrow({where:{event:{paymentId:sp.id}}});
 const remaining=splitItems.find(i=>i.id!==fulfilled.paymentItemId);
 assert.ok(remaining);
 const partial={operationId:randomUUID(),paymentId:sp.id,reason:'QA partial',items:[{paymentItemId:remaining.id,amountKopecks:'10000'}]};
 assert.equal((await createRefund(db,ownerSession,split.row.id,partial,'qa98',qa)).status,200);
 for(let i=0;i<2;i++)await advanceFakeRefund(db2,ownerSession,split.row.id,partial.operationId,{operationId:randomUUID(),scenario:'success'},'qa98',qa);
 assert.equal(await db.refundEvent.count({where:{refundId:partial.operationId,status:'SUCCEEDED'}}),1);
 assert.equal(await db.fulfillmentItem.count({where:{event:{paymentId:sp.id}}}),1);
 assert.equal(await db.offlineSale.count({where:{itemId:remaining.itemId}}),0);
 assert.equal((await db.reservation.findUniqueOrThrow({where:{id:split.row.items.find(i=>i.id===remaining.orderItemId).reservationId}})).status,'ACTIVE');
 const splitCheck=await recordCheck(db,ownerSession,qa,{paymentId:sp.id,operationId:randomUUID()});
 assert.deepEqual(splitCheck.event.foundCodes,[]);
 const actionNext=(await fresh(g.row.id)).status==='CONFIRMED'?'PICKUP_PROCESS':'PICKUP_READY';
 assert.equal((await proceed(g,await cmd(g,actionNext))).status,409);
});
