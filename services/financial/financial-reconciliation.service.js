import {randomUUID,createHash} from 'node:crypto';
import {assertFinancialQa,financialQa} from '../../config/financial.js';
import {inventoryTransaction} from '../admin-staff.service.js';
import {reject} from '../auth.service.js';
import {inspectFakePayment} from './financial-provider-read.js';
import {compareBatch,inspectPayment,jsonSafe} from './financial-policy.js';
const last={orderBy:{version:'desc'},take:1};
// Sequential reads on one transaction avoid parallel adapter queries. Only
// diagnostic fields are selected; no provider request, contact or payment URL.
export async function localSnapshot(tx,id){
 const p=await tx.payment.findUnique({where:{id},select:{id:true,orderId:true,provider:true,shopId:true,providerPaymentId:true,providerTest:true,scenario:true,status:true,version:true,currency:true,itemsKopecks:true,deliveryKopecks:true,amountKopecks:true,reserveUntil:true,logisticsId:true,deliveryQuoteId:true}});
 if(!p)reject(404);
 p.events=await tx.paymentEvent.findMany({where:{paymentId:id},...last,select:{id:true,status:true,version:true,source:true,reason:true,observedProviderId:true,observedShopId:true,observedStatus:true,observedAmountKopecks:true,observedCurrency:true,observedLocalPaymentId:true,observedOrderId:true,observedTest:true,observedPaid:true,createdAt:true}});
 p.logistics=await tx.orderLogistics.findUnique({where:{id:p.logisticsId},select:{orderId:true}});
 p.deliveryQuote=p.deliveryQuoteId?await tx.deliveryQuote.findUnique({where:{id:p.deliveryQuoteId},select:{deliveryKopecks:true,logisticsId:true}}):null;
 p.items=await tx.paymentItem.findMany({where:{paymentId:id},select:{id:true,orderItemId:true,itemId:true,amountKopecks:true,branchId:true}});
 for(const pi of p.items){
  pi.orderItem=await tx.orderItem.findUnique({where:{id:pi.orderItemId},select:{orderId:true}});
  const f=await tx.fulfillmentItem.findUnique({where:{paymentItemId:pi.id}});pi.fulfillmentItem=f;
  if(f){f.event=await tx.fulfillmentEvent.findUnique({where:{id:f.eventId},select:{paymentId:true,orderId:true,paymentEventId:true,action:true,shipmentId:true}});f.sale=await tx.offlineSale.findUnique({where:{id:f.saleId},select:{itemId:true,priceKopecks:true,paymentMethod:true,currency:true}});}
 }
 p.refunds=await tx.refund.findMany({where:{paymentId:id},select:{id:true,amountKopecks:true,currency:true},take:501});
 // No partial result may resolve discrepancies.
 if(p.refunds.length>500)reject(409);
 for(const r of p.refunds){
  r.items=await tx.refundItem.findMany({where:{refundId:r.id}});
  r.events=await tx.refundEvent.findMany({where:{refundId:r.id},...last,select:{version:true,status:true,providerRefundId:true,observation:true,createdAt:true}});
  r.providerIdentity=await tx.refundProviderIdentity.findUnique({where:{refundId:r.id}});
  r.job=await tx.refundSyncJob.findUnique({where:{refundId:r.id}});
 }
 p.fiscalOperations=await tx.fiscalOperation.findMany({where:{paymentId:id},select:{id:true,sourceEventId:true,status:true,version:true,test:true,currency:true,amountKopecks:true}});
 for(const op of p.fiscalOperations){
  op.items=await tx.fiscalItem.findMany({where:{operationId:op.id},select:{paymentItemId:true,lineKey:true,amountKopecks:true}});
  op.events=await tx.fiscalEvent.findMany({where:{operationId:op.id},...last});
  op.job=await tx.fiscalSyncJob.findUnique({where:{operationId:op.id}});
  op.sourceEvent=await tx.paymentEvent.findUnique({where:{id:op.sourceEventId},select:{paymentId:true,status:true,source:true,reason:true}});
 }
 p.syncJob=await tx.paymentSyncJob.findUnique({where:{paymentId:id}});
 p.webhooks=await tx.paymentWebhookInbox.findMany({where:{paymentId:id},select:{status:true,nextAttemptAt:true,leaseUntil:true}});
 return p;
}
export async function inspectLocal(db,id){
 return db.$transaction(async tx=>{
  const [clock]=await tx.$queryRaw`SELECT transaction_timestamp() AS time`;
  const p=await localSnapshot(tx,id);
  return jsonSafe({paymentId:p.id,version:p.version,observedAt:clock.time,scope:'LOCAL_HISTORY_ONLY',status:p.status,currency:p.currency,amountKopecks:p.amountKopecks,refunds:p.refunds.map(r=>({id:r.id,amountKopecks:r.amountKopecks,status:r.events[0]?.status??'UNKNOWN',version:r.events[0]?.version??0})),fiscalOperations:p.fiscalOperations.map(f=>({id:f.id,status:f.status,version:f.version})),...inspectPayment(p,clock.time)});
 },{isolationLevel:'RepeatableRead'});
}
export async function recordCheck(db,session,env,{paymentId,operationId},offlineSnapshot=null){
 if(!financialQa(env))reject(503);
 return inventoryTransaction(db,session,async(tx,actor)=>{
  if(actor.role!=='OWNER')reject(403);
  await assertFinancialQa(tx,env);
  // Same lock order as refunds/fulfillment, then payment as fiscalization does.
  const locked=await tx.$queryRaw`SELECT o.id FROM "Order" o JOIN "Payment" p ON p."orderId"=o.id WHERE p.id=${paymentId}::uuid FOR UPDATE OF o`;
  if(!locked.length)reject(404);
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id=${paymentId}::uuid FOR UPDATE`;
  const inputFingerprint=createHash('sha256').update(JSON.stringify({paymentId,offlineSnapshot},(_,v)=>typeof v==='bigint'?String(v):v)).digest('hex');
  const prior=await tx.financialReconciliationRun.findUnique({where:{id:operationId},include:{event:true}});
  if(prior){if(prior.paymentId!==paymentId||prior.employeeId!==actor.id||prior.inputFingerprint!==inputFingerprint)reject(409);const {inputFingerprint:_,...safe}=prior;return jsonSafe(safe);}
  await tx.$queryRaw`SELECT id FROM "FiscalOperation" WHERE "paymentId"=${paymentId}::uuid ORDER BY id FOR SHARE`;
  const p=await localSnapshot(tx,paymentId);
  if(p.provider!=='FAKE'&&!(p.provider==='YOOKASSA'&&p.providerTest===true))reject(409);
  const [clock]=await tx.$queryRaw`SELECT clock_timestamp() AS time`;
  const checked=inspectPayment(p,clock.time);
  if(p.provider==='FAKE'){
   const observed=await inspectFakePayment(p,env);
   const comparison=['PROVIDER_IDENTITY_CONFLICT','PROVIDER_AMOUNT_MISMATCH','PROVIDER_CURRENCY_MISMATCH','PROVIDER_STATUS_CONFLICT'];
   checked.checkedCodes=[...checked.checkedCodes,...(observed.complete?comparison:[]),'PROVIDER_IDENTITY_UNKNOWN','PROVIDER_UNAVAILABLE'];
   checked.foundCodes=[...checked.foundCodes,...observed.codes];
  }
  // Only trusted QA test code may provide a normalized, in-memory provider
  // snapshot. HTTP routes never forward this argument; no transport is created.
  if(p.provider==='YOOKASSA'){
   const baseline=[{id:p.id,kind:'PAYMENT',provider:p.provider,shopId:p.shopId,mode:'TEST',paymentId:p.id,externalId:p.providerPaymentId,status:p.status,currency:p.currency,amountKopecks:p.amountKopecks},
    ...p.refunds.map(r=>({id:r.id,kind:'REFUND',provider:p.provider,shopId:p.shopId,mode:'TEST',paymentId:p.providerPaymentId,externalId:r.providerIdentity?.providerRefundId??null,status:r.events[0]?.status??'UNKNOWN',currency:r.currency,amountKopecks:r.amountKopecks}))];
   const diagnosticCodes=['PROVIDER_IDENTITY_CONFLICT','PROVIDER_AMOUNT_MISMATCH','PROVIDER_CURRENCY_MISMATCH','PROVIDER_STATUS_CONFLICT','PROVIDER_NOT_FOUND','PROVIDER_ORPHAN_OPERATION','PROVIDER_DUPLICATE_ID','PROVIDER_IDENTITY_UNKNOWN','PROVIDER_INCOMPLETE','PROVIDER_NOT_CHECKED'];
   checked.checkedCodes=[...checked.checkedCodes,'PROVIDER_NOT_CHECKED'];
   if(!offlineSnapshot){checked.foundCodes.push('PROVIDER_NOT_CHECKED');}
   else{
    if(offlineSnapshot.sourceVersion!==p.version||JSON.stringify(offlineSnapshot.refundVersions??{})!==JSON.stringify(Object.fromEntries(p.refunds.map(r=>[r.id,r.events[0]?.version??0]).sort(([a],[b])=>a.localeCompare(b))))||!Array.isArray(offlineSnapshot.items)||offlineSnapshot.items.length>500||offlineSnapshot.items.some(x=>x.provider!=='YOOKASSA'||x.mode!=='TEST'||x.shopId!==p.shopId||!['PAYMENT','REFUND'].includes(x.kind)))reject(400);
    const result=compareBatch(baseline,offlineSnapshot.items,{complete:offlineSnapshot.complete===true});
    const found=[...new Set(result.issues.flatMap(x=>x.codes))];
    checked.checkedCodes=[...new Set([...checked.checkedCodes,...(result.complete?diagnosticCodes:found),'PROVIDER_INCOMPLETE'])];
    checked.foundCodes.push(...found,...(!result.complete?['PROVIDER_INCOMPLETE']:[]));
    if(!result.complete)checked.foundCodes.push('PROVIDER_NOT_CHECKED');
   }
  }
  checked.foundCodes=[...new Set(checked.foundCodes)].sort();
  const run=await tx.financialReconciliationRun.create({data:{id:operationId,paymentId,employeeId:actor.id,sourceVersion:p.version,inputFingerprint,sourceVersions:{refunds:p.refunds.map(r=>({id:r.id,version:r.events[0]?.version??0})).sort((a,b)=>a.id.localeCompare(b.id)),fiscal:p.fiscalOperations.map(f=>({id:f.id,version:f.version})).sort((a,b)=>a.id.localeCompare(b.id))}}});
  const event=await tx.financialReconciliationEvent.create({data:{id:randomUUID(),runId:run.id,observationKind:p.provider==='FAKE'?'QA_FAKE_READ':offlineSnapshot?'QA_OFFLINE_SNAPSHOT':'LOCAL_HISTORY_ONLY',...checked}});
  const existing=await tx.financialDiscrepancy.findMany({where:{paymentId},include:{events:last}});
  const byCode=new Map(existing.map(d=>[d.code,d]));
  for(const code of checked.checkedCodes){
   const found=checked.foundCodes.includes(code);let d=byCode.get(code);
   if(!d&&!found)continue;
   if(!d)d=await tx.financialDiscrepancy.create({data:{id:randomUUID(),paymentId,code}});
   const prev=d.events?.[0];
   // Acknowledgements survive repeated detection; resolution is only from a new check.
   if(found&&prev&&prev.status!=='RESOLVED'||!found&&prev?.status==='RESOLVED')continue;
   await tx.financialDiscrepancyEvent.create({data:{id:randomUUID(),discrepancyId:d.id,version:(prev?.version??0)+1,status:found?'OPEN':'RESOLVED',employeeId:actor.id,runId:run.id}});
  }
  const {inputFingerprint:_,...safe}=run;return jsonSafe({...safe,event});
 });
}
export async function reviewIssue(db,session,env,{id,operationId,status,comment,version}){
 if(!financialQa(env))reject(503);
 return inventoryTransaction(db,session,async(tx,actor)=>{
  if(actor.role!=='OWNER')reject(403);await assertFinancialQa(tx,env);
  const d=await tx.financialDiscrepancy.findUnique({where:{id}});
  if(!d)reject(404);
  await tx.$queryRaw`SELECT id FROM "FinancialDiscrepancy" WHERE id=${id}::uuid FOR UPDATE`;
  const prior=await tx.financialDiscrepancyEvent.findUnique({where:{id:operationId}});
  if(prior){if(prior.discrepancyId!==id||prior.employeeId!==actor.id||prior.status!==status||prior.comment!==(comment??null)||prior.version!==version+1)reject(409);return prior;}
  const prev=await tx.financialDiscrepancyEvent.findFirst({where:{discrepancyId:id},orderBy:{version:'desc'}});
  if(!prev||prev.version!==version||prev.status==='RESOLVED'||!['ACKNOWLEDGED','REVIEW_REQUIRED'].includes(status))reject(409);
  return tx.financialDiscrepancyEvent.create({data:{id:operationId,discrepancyId:id,version:version+1,employeeId:actor.id,status,comment}});
 });
}
