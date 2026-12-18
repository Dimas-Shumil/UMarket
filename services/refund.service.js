import {randomUUID} from 'node:crypto';
import {inventoryTransaction} from './admin-staff.service.js';
import {lockLogisticsOrder} from './order-logistics.service.js';
import {reject} from './auth.service.js';
import {denied} from './reservation.service.js';
import {assertYooKassaQaDatabase} from '../config/payment.js';
import {assertRefundQa} from '../config/refund.js';
import {normalizeInput,providerRequest,digest,latest,terminal,uuid,refundReadSelect,refundSummary} from './refunds/refund-policy.js';
import {fakeRefundObservation} from './refunds/fake-refund-provider.js';

const include={items:true,events:{orderBy:{version:'desc'},take:1},payment:true,job:true,providerIdentity:true};
const view=r=>({id:r.id,status:latest(r)?.status??'CREATED',amountKopecks:String(r.amountKopecks)});
const success=r=>({status:200,result:view(r)});
async function append(tx,r,action,status,{id=randomUUID(),fingerprint=digest([r.id,action,status]),observation=null,reason='QA'}={}){
 await tx.refundCommand.create({data:{id,refundId:r.id,action,fingerprint}});
 return tx.refundEvent.create({data:{id:randomUUID(),refundId:r.id,commandId:id,version:(latest(r)?.version??0)+1,status,providerRefundId:observation?.id??null,observation:observation??undefined,reason}});
}
async function owner(tx,actor,env,orderId){
 await assertRefundQa(tx,env);if(actor.role!=='OWNER')reject(403);
 await lockLogisticsOrder(tx,orderId);
}
export async function createRefund(db,session,orderId,input,requestId,env=process.env,qaProvider=null){
 const x=normalizeInput(input);
 return inventoryTransaction(db,session,async(tx,actor)=>{
  await owner(tx,actor,env,orderId);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${x.operationId},906))`;
  const prior=await tx.refund.findUnique({where:{id:x.operationId},include});
  if(prior)return prior.payment.orderId===orderId&&prior.employeeId===actor.id&&prior.fingerprint===x.fingerprint?success(prior):denied('Идентификатор возврата уже использован.');
  const p=await tx.payment.findFirst({where:{id:x.paymentId,orderId,status:'SUCCEEDED'},include:{items:true,refunds:refundReadSelect}});
  // Real YooKassa execution is deliberately not selectable by the application.
  if(!p||!p.providerPaymentId||!(p.provider==='FAKE'||qaProvider&&p.provider==='YOOKASSA'&&p.providerTest===true))return denied('Нет подтверждённой тестовой оплаты.');
  if(p.provider==='YOOKASSA')await assertYooKassaQaDatabase(tx,env);
  const budget=refundSummary(p,{lines:true});
  if(x.amountKopecks>BigInt(budget.availableKopecks)||x.items.some(i=>{const b=budget.lines.find(l=>l.paymentItemId===i.paymentItemId);return !b||i.amountKopecks>BigInt(b.availableKopecks);}))return denied('Превышен доступный остаток возврата.');
  const shipped=await tx.$queryRaw`SELECT DISTINCT pi.id FROM "FulfillmentEvent" e JOIN "ShipmentItem" si ON si."shipmentId"=e."shipmentId" JOIN "PaymentItem" pi ON pi."orderItemId"=si."orderItemId" WHERE e."paymentId"=${p.id}::uuid AND pi."paymentId"=e."paymentId" AND e.action='SHIPMENT_DISPATCHED' AND NOT EXISTS(SELECT 1 FROM "FulfillmentItem" fi WHERE fi."paymentItemId"=pi.id)`;
  if(shipped.some(s=>x.items.some(i=>i.paymentItemId===null||i.paymentItemId===s.id)))return denied('Отправление в пути. Требуется отдельное согласование возврата.');
  const r=await tx.refund.create({data:{id:x.operationId,paymentId:p.id,employeeId:actor.id,amountKopecks:x.amountKopecks,currency:p.currency,reason:x.reason,fingerprint:x.fingerprint,providerRequest:providerRequest(p,x.amountKopecks)}});
  for(const i of x.items)await tx.refundItem.create({data:{id:randomUUID(),refundId:r.id,...i}});
  const e=await append(tx,r,'CREATE','CREATED',{id:r.id,fingerprint:r.fingerprint});
  await tx.refundSyncJob.create({data:{refundId:r.id}});
  await tx.auditEvent.create({data:{objectType:'Order',objectId:orderId,actorId:actor.id,requestId,action:'REFUND_CREATED',changes:{refundId:r.id,amountKopecks:String(r.amountKopecks)}}});
  return success({...r,events:[e]});
 });
}
// Each request advances at most one durable step. A lost response is recovered
// by rereading the ledger; no new key is issued, and terminal state is immutable.
export async function advanceFakeRefund(db,session,orderId,refundId,input,requestId,env=process.env){
 if(typeof refundId!=='string'||!uuid.test(refundId)||!input||typeof input.operationId!=='string'||!uuid.test(input.operationId)||!['success','cancel','pending','unknown'].includes(input.scenario)||Object.keys(input).some(k=>!['operationId','scenario'].includes(k)))reject(400);
 return inventoryTransaction(db,session,async(tx,actor)=>{
  await owner(tx,actor,env,orderId);
  const r=await tx.refund.findUnique({where:{id:refundId},include});
  if(!r||r.payment.orderId!==orderId)reject(404);
  if(r.payment.provider!=='FAKE')reject(503);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.operationId},906))`;
  const hash=digest([r.id,input.scenario]),prior=await tx.refundCommand.findUnique({where:{id:input.operationId}});
  if(prior)return prior.refundId===r.id&&prior.fingerprint===hash?success(r):denied('Идентификатор операции уже использован.');
  const state=latest(r).status;if(terminal(state))return success(r);
  const status=state==='CREATED'?'SUBMITTING':({success:'SUCCEEDED',cancel:'CANCELLED',pending:'PENDING',unknown:'UNKNOWN'})[input.scenario];
  const observation=['SUCCEEDED','CANCELLED','PENDING'].includes(status)?fakeRefundObservation(r,r.payment,status):null;
  const e=await append(tx,r,state==='CREATED'?'SUBMIT':'OBSERVE',status,{id:input.operationId,fingerprint:hash,observation,reason:status==='UNKNOWN'?'QA_TRANSPORT_UNKNOWN':'QA'});
  if(terminal(status))await tx.refundSyncJob.deleteMany({where:{refundId:r.id}});
  else await tx.refundSyncJob.update({where:{refundId:r.id},data:{attempts:{increment:1},nextAttemptAt:new Date(Date.now()+30000),reviewRequired:status==='UNKNOWN'}});
  await tx.auditEvent.create({data:{objectType:'Order',objectId:orderId,actorId:actor.id,requestId,action:'REFUND_'+status,changes:{refundId:r.id,version:e.version,amountKopecks:String(r.amountKopecks)}}});
  return success({...r,events:[e]});
 });
}

// Internal QA seam. Commit SUBMITTING before the injected transport is invoked.
// Never repeat POST after an uncertain submission, even within the provider window.
export async function syncYooKassaRefund(db,session,orderId,refundId,adapter,env=process.env){
 if(!adapter||typeof adapter.submit!=='function'||typeof adapter.get!=='function'||typeof refundId!=='string'||!uuid.test(refundId))reject(400);
 const prepared=await inventoryTransaction(db,session,async(tx,actor)=>{
  await owner(tx,actor,env,orderId);await assertYooKassaQaDatabase(tx,env);
  const r=await tx.refund.findUnique({where:{id:refundId},include});
  if(!r||r.payment.orderId!==orderId)reject(404);
  if(r.payment.provider!=='YOOKASSA'||r.payment.providerTest!==true)reject(503);
  const state=latest(r).status;if(terminal(state))return {done:true,r};
  const time=new Date(),leaseToken=randomUUID(),leaseUntil=new Date(+time+60000);
  if(r.job?.leaseUntil>time)return {done:true,r};
  if(state==='CREATED'){
   const event=await append(tx,r,'SUBMIT','SUBMITTING');
   await tx.refundSyncJob.update({where:{refundId:r.id},data:{attempts:{increment:1},leaseToken,leaseUntil,nextAttemptAt:leaseUntil}});
   return {r:{...r,events:[event]},submit:true,leaseToken};
  }
  if(r.job?.nextAttemptAt>Date.now())return {done:true,r};
  if(!r.providerIdentity){
   const event=await append(tx,r,'OBSERVE','UNKNOWN',{reason:'MANUAL_REVIEW'});
   await tx.refundSyncJob.update({where:{refundId:r.id},data:{leaseToken:null,leaseUntil:null,reviewRequired:true,nextAttemptAt:new Date(Date.now()+3600000)}});
   return {done:true,r:{...r,events:[event]}};
  }
  await tx.refundSyncJob.update({where:{refundId:r.id},data:{attempts:{increment:1},leaseToken,leaseUntil,nextAttemptAt:leaseUntil}});
  return {r,submit:false,leaseToken};
 });
 const old=prepared.r;if(prepared.done)return success(old);
 let observation=null;
 try{
  const o=prepared.submit?await adapter.submit(old,old.payment):await adapter.get(old,old.payment,old.providerIdentity.providerRefundId);
  if(o&&typeof o.id==='string'&&uuid.test(o.id)&&o.paymentId===old.payment.providerPaymentId&&o.shopId===old.payment.shopId&&o.currency===old.currency&&o.amountKopecks===String(old.amountKopecks)&&['PENDING','SUCCEEDED','CANCELLED'].includes(o.status)&&(!old.providerIdentity||o.id===old.providerIdentity.providerRefundId))observation={id:o.id,paymentId:o.paymentId,shopId:o.shopId,status:o.status,currency:o.currency,amountKopecks:o.amountKopecks};
 }catch{/* Unknown is not cancellation. */}
 return inventoryTransaction(db,session,async(tx,actor)=>{
  await owner(tx,actor,env,orderId);await assertYooKassaQaDatabase(tx,env);
  const r=await tx.refund.findUniqueOrThrow({where:{id:refundId},include});
  if(latest(r).version!==latest(old).version||r.job?.leaseToken!==prepared.leaseToken)return success(r);
  const status=observation?.status??'UNKNOWN';
  const event=await append(tx,r,'OBSERVE',status,{observation,reason:observation?'PROVIDER_RESULT':'TRANSPORT_UNKNOWN'});
  if(terminal(status))await tx.refundSyncJob.deleteMany({where:{refundId:r.id}});
  else await tx.refundSyncJob.update({where:{refundId:r.id},data:{leaseToken:null,leaseUntil:null,reviewRequired:!observation&&!r.providerIdentity,nextAttemptAt:new Date(Date.now()+60000)}});
  return success({...r,events:[event]});
 });
}
// Webhooks are merely hints, never financial evidence. No public webhook or
// network worker is mounted during 09.6. A trusted QA caller can enqueue a GET.
export async function queueRefundHint(db,session,orderId,refundId,eventType,env=process.env){
 if(!['refund.succeeded','refund.canceled'].includes(eventType))reject(400);
 return inventoryTransaction(db,session,async(tx,actor)=>{
  await owner(tx,actor,env,orderId);await assertYooKassaQaDatabase(tx,env);
  const r=await tx.refund.findUnique({where:{id:refundId},include});
  if(!r||r.payment.orderId!==orderId||r.payment.provider!=='YOOKASSA'||!r.providerIdentity)reject(404);
  const b=r.providerIdentity;
  await tx.refundWebhookInbox.createMany({data:[{provider:b.provider,shopId:b.shopId,providerRefundId:b.providerRefundId,eventType}],skipDuplicates:true});
  if(!terminal(latest(r).status))await tx.refundSyncJob.updateMany({where:{refundId:r.id},data:{nextAttemptAt:new Date()}});
  return success(r);
 });
}
