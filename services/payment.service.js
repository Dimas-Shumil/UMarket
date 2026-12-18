import { createHash, randomUUID } from 'node:crypto';
import { assertFakeDatabase, requireFakePayment, fakeScenarios, fakeIdentity } from '../config/payment.js';
import { reject } from './auth.service.js';
import { lockedSession } from './shopping.service.js';
import { checkOrderAccess } from './order-access.service.js';
import { inventoryTransaction } from './admin-staff.service.js';
import { branchIds, loadAdminOrder } from './order-read.service.js';
import { canManage } from './order-admin-policy.js';
import { lockLogisticsOrder, loadLogisticsOrder } from './order-logistics.service.js';
import { now } from './reservation.service.js';
import { observationEvent, paymentSnapshot, terminalPayment } from './payment-policy.js';
import { createFakeProvider } from './payments/fake-provider.js';
import { jsonSafe } from './order-policy.js';

// Internal service only. No public payment routes or client-controlled provider evidence.
const transaction=(db,fn)=>db.$transaction(fn,{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000});
const conflict=()=>{throw Object.assign(new Error('Платёж недоступен: проверьте заказ и состояние оплаты.'),{status:409});};
const uuid=value=>{if(typeof value!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)))reject(400);return value.toLowerCase();};
const hash=value=>createHash('sha256').update(JSON.stringify(jsonSafe(value))).digest('hex');
const lockOperation=(tx,id)=>tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${id},901))`;
const derivedId=id=>{const s=hash(['observe-after-submit-v1',id]);return `${s.slice(0,8)}-${s.slice(8,12)}-4${s.slice(13,16)}-8${s.slice(17,20)}-${s.slice(20,32)}`;};
const checkInput=input=>{const operationId=uuid(input?.operationId);if(!Number.isSafeInteger(input?.orderVersion)||input.orderVersion<1||!fakeScenarios.includes(input?.scenario)||Object.keys(input).some(k=>!['operationId','orderVersion','scenario'].includes(k)))reject(400);return {...input,operationId};};
async function record(tx,p,operationId,action,fingerprint,event,initial=false) {
  const version=initial?1:p.version+1;
  await tx.paymentCommand.create({data:{id:operationId,paymentId:p.id,action,fingerprint,resultVersion:version,resultStatus:event.status}});
  await tx.paymentEvent.create({data:{paymentId:p.id,commandId:operationId,version,previousStatus:initial?null:p.status,...event}});
  return initial?p:tx.payment.update({where:{id:p.id},data:{status:event.status,version,updatedAt:await now(tx)}});
}
async function noop(tx,p,operationId,action,fingerprint) {
  await tx.paymentCommand.create({data:{id:operationId,paymentId:p.id,action,fingerprint,resultVersion:p.version,resultStatus:p.status}});
  return p;
}
async function createLockedAttempt(tx,row,input,actorKey) {
  const fingerprint=hash(['CREATE',row.id,input.orderVersion,input.scenario,actorKey]);
  const prior=await tx.paymentCommand.findUnique({where:{id:input.operationId},include:{payment:true}});
  if(prior){if(prior.action!=='CREATE'||prior.payment.orderId!==row.id||prior.fingerprint!==fingerprint)conflict();return prior.payment;}
  if(row.version!==input.orderVersion || await tx.payment.findFirst({where:{orderId:row.id,status:{not:'CANCELLED'}},select:{id:true}}))conflict();
  const snapshot=paymentSnapshot(row,await now(tx));if(!snapshot)conflict();
  const last=await tx.payment.findFirst({where:{orderId:row.id},orderBy:{attempt:'desc'},select:{attempt:true}});
  const id=randomUUID();
  const p=await tx.payment.create({data:{id,orderId:row.id,attempt:(last?.attempt??0)+1,...fakeIdentity,providerPaymentId:`fake:${id}`,idempotencyKey:input.operationId,scenario:input.scenario,...snapshot}});
  return record(tx,p,input.operationId,'CREATE',fingerprint,{status:'CREATED',source:'LOCAL',reason:'CREATED'},true);
}
// Session/guest possession is verified before and after acquiring the stock/order locks.
export async function createPaymentAttempt(db,session,orderId,input,security,env=process.env,guestProof=null) {
  requireFakePayment(env);orderId=uuid(orderId);input=checkInput(input);
  if(!session?.id)reject(401);
  return transaction(db,async tx=>{
    await assertFakeDatabase(tx,env);
    const fresh=await lockedSession(tx,session.id);
    const initial=await tx.order.findUnique({where:{id:orderId}});await checkOrderAccess(tx,initial,fresh,guestProof,security);
    await lockOperation(tx,input.operationId);await lockLogisticsOrder(tx,orderId);
    const row=await loadLogisticsOrder(tx,orderId);await checkOrderAccess(tx,row,fresh,guestProof,security);
    // All authorized sessions for this order use the same idempotency scope.
    return createLockedAttempt(tx,row,input,'buyer:'+orderId);
  });
}
export async function createAdminPaymentAttempt(db,session,orderId,input,env=process.env) {
  requireFakePayment(env);orderId=uuid(orderId);input=checkInput(input);
  return inventoryTransaction(db,session,async(tx,actor)=>{
    await assertFakeDatabase(tx,env);
    const ids=await branchIds(tx,actor);const initial=await loadAdminOrder(tx,actor,orderId,ids);if(!canManage(actor,ids,initial))reject(403);
    await lockOperation(tx,input.operationId);await lockLogisticsOrder(tx,orderId);
    const row=await loadLogisticsOrder(tx,orderId);if(!canManage(actor,ids,row))reject(403);
    return createLockedAttempt(tx,row,input,'employee:'+actor.id);
  });
}
async function withPayment(db,id,operationId,env,work) {
  requireFakePayment(env);id=uuid(id);operationId=uuid(operationId);
  return transaction(db,async tx=>{
    await assertFakeDatabase(tx,env);await lockOperation(tx,operationId);
    const ref=await tx.payment.findUnique({where:{id},select:{orderId:true}});if(!ref)reject(404);
    await lockLogisticsOrder(tx,ref.orderId);
    const p=await tx.payment.findUniqueOrThrow({where:{id},include:{deliveryQuote:{select:{expiresAt:true}}}});
    const prior=await tx.paymentCommand.findUnique({where:{id:operationId}});
    if(prior&&prior.paymentId!==id)conflict();
    return work(tx,p,prior,operationId);
  });
}
async function begin(db,id,operationId,env) {
  return withPayment(db,id,operationId,env,async(tx,p,prior,op)=>{
    const fp=hash(['BEGIN',p.id]);
    if(prior){if(!['SUBMIT','ABANDON','SUBMIT_NOOP'].includes(prior.action)||prior.fingerprint!==fp)conflict();return {payment:p,send:false};}
    if(p.status!=='CREATED')return {payment:await noop(tx,p,op,'SUBMIT_NOOP',fp),send:false};
    const time=await now(tx);
    // No external call has happened in CREATED. A stale/blocked unsubmitted attempt can be abandoned safely.
    if(p.reserveUntil<=time || p.deliveryQuote?.expiresAt<=time || await tx.orderIssue.count({where:{orderId:p.orderId,resolvedAt:null}})) {
      return {payment:await record(tx,p,op,'ABANDON',fp,{status:'CANCELLED',source:'LOCAL',reason:'NOT_SUBMITTED'}),send:false};
    }
    return {payment:await record(tx,p,op,'SUBMIT',fp,{status:'SUBMITTING',source:'LOCAL',reason:'SUBMITTING'}),send:true};
  });
}
async function applyObservation(db,id,operationId,env,observation) {
  return withPayment(db,id,operationId,env,async(tx,p,prior,op)=>{
    const event=observationEvent(p,observation),fp=hash(['RECOVER',p.id]);
    if(prior){if(!['OBSERVE','OBSERVE_NOOP'].includes(prior.action)||prior.fingerprint!==fp)conflict();return p;}
    if(terminalPayment(p.status))return noop(tx,p,op,'OBSERVE_NOOP',fp);
    if(!['SUBMITTING','PENDING','UNKNOWN'].includes(p.status))conflict();
    if(event.providerEventId){
      const existing=await tx.paymentEvent.findUnique({where:{paymentId_providerEventId:{paymentId:p.id,providerEventId:event.providerEventId}}});
      if(existing){if(Object.entries(event).some(([k,v])=>existing[k]!==v))conflict();return noop(tx,p,op,'OBSERVE_NOOP',fp);}
    }
    return record(tx,p,op,'OBSERVE',fp,event);
  });
}
// Commit SUBMITTING before the adapter call; do not hold DB locks across I/O.
export async function submitFakePayment(db,id,operationId,env=process.env) {
  const provider=createFakeProvider(env),op=uuid(operationId);id=uuid(id);
  const start=await begin(db,id,op,env);if(!start.send)return start.payment;
  let observation;try{observation=await provider.submit(start.payment);}catch{/* uncertain, retain stock */}
  return applyObservation(db,id,derivedId(op),env,observation);
}
// Recovery polls the fake provider, never starts a second submission from SUBMITTING.
export async function recoverFakePayment(db,id,operationId,env=process.env) {
  const provider=createFakeProvider(env);id=uuid(id);operationId=uuid(operationId);
  const result=await withPayment(db,id,operationId,env,async(tx,p,prior,op)=>{
    const fp=hash(['RECOVER',p.id]);
    if(prior){
      const observed=['OBSERVE','OBSERVE_NOOP'].includes(prior.action)&&prior.fingerprint===fp;
      const submitted=['SUBMIT','ABANDON','SUBMIT_NOOP'].includes(prior.action)&&prior.fingerprint===hash(['BEGIN',p.id]);
      if(!observed&&!submitted)conflict();return {payment:p,done:true};
    }
    if(terminalPayment(p.status))return {payment:await noop(tx,p,op,'OBSERVE_NOOP',fp),done:true};
    return {payment:p,done:false};
  });
  const p=result.payment;if(result.done)return p;
  if(p.status==='CREATED')return submitFakePayment(db,id,operationId,env);
  let observation;try{observation=await provider.get(p);}catch{/* uncertain, retain stock */}
  return applyObservation(db,id,operationId,env,observation);
}
