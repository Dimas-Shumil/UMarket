import { createHash, randomUUID } from 'node:crypto';
import { assertFakeDatabase, requireFakePayment, fakeScenarios, fakeIdentity, requireYooKassaQa, assertYooKassaQaDatabase, yookassaConfig } from '../config/payment.js';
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
import { createYooKassaProvider, yookassaRequest, methodAmountAllowed } from './payments/yookassa-provider.js';
import { createYooKassaTransport } from './payments/yookassa-transport.js';
import { yookassaObservation, retryDecision, RETRY_WINDOW_MS } from './payments/yookassa-policy.js';
import { jsonSafe } from './order-policy.js';
import { schedulePayment } from './payments/payment-sync-queue.js';

// Internal service only. No public payment routes or client-controlled provider evidence.
const transaction=(db,fn)=>db.$transaction(fn,{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000});
const conflict=()=>{throw Object.assign(new Error('Платёж недоступен: проверьте заказ и состояние оплаты.'),{status:409});};
const uuid=value=>{if(typeof value!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)))reject(400);return value.toLowerCase();};
const hash=value=>createHash('sha256').update(JSON.stringify(jsonSafe(value))).digest('hex');
const lockOperation=(tx,id)=>tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${id},901))`;
const derivedId=id=>{const s=hash(['observe-after-submit-v1',id]);return `${s.slice(0,8)}-${s.slice(8,12)}-4${s.slice(13,16)}-8${s.slice(17,20)}-${s.slice(20,32)}`;};
const checkInput=(input,context)=>{
  const operationId=uuid(input?.operationId),fake=context.identity.provider==='FAKE';
  if(!Number.isSafeInteger(input?.orderVersion)||input.orderVersion<1||
      (fake&&!fakeScenarios.includes(input?.scenario))||Object.keys(input).some(k=>!['operationId','orderVersion',...(fake?['scenario']:[])].includes(k)))reject(400);
  return {...input,operationId};
};
const fakeContext=env=>({identity:fakeIdentity,guard:tx=>assertFakeDatabase(tx,env),adapter:()=>createFakeProvider(env)});
const sameProvider=(p,context)=>p.provider===context.identity.provider&&p.shopId===context.identity.shopId;
const isYoo=context=>context.identity.provider==='YOOKASSA';
async function record(tx,p,operationId,action,fingerprint,event,initial=false,changes={}) {
  const version=initial?1:p.version+1;
  await tx.paymentCommand.create({data:{id:operationId,paymentId:p.id,action,fingerprint,resultVersion:version,resultStatus:event.status}});
  await tx.paymentEvent.create({data:{paymentId:p.id,commandId:operationId,version,previousStatus:initial?null:p.status,...event}});
  return initial?p:tx.payment.update({where:{id:p.id},data:{...changes,status:event.status,version,updatedAt:await now(tx)}});
}
async function noop(tx,p,operationId,action,fingerprint) {
  await tx.paymentCommand.create({data:{id:operationId,paymentId:p.id,action,fingerprint,resultVersion:p.version,resultStatus:p.status}});
  return p;
}
async function createLockedAttempt(tx,row,input,actorKey,context) {
  // Retain the previous Fake fingerprint exactly for historical replay.
  const fingerprint=hash(isYoo(context)?['CREATE',row.id,input.orderVersion,context.identity,actorKey]:['CREATE',row.id,input.orderVersion,input.scenario,actorKey]);
  const prior=await tx.paymentCommand.findUnique({where:{id:input.operationId},include:{payment:true}});
  if(prior){if(prior.action!=='CREATE'||prior.payment.orderId!==row.id||!sameProvider(prior.payment,context)||prior.fingerprint!==fingerprint)conflict();return prior.payment;}
  if(row.version!==input.orderVersion || await tx.payment.findFirst({where:{orderId:row.id,status:{not:'CANCELLED'}},select:{id:true}}))conflict();
  const snapshot=paymentSnapshot(row,await now(tx));if(!snapshot||(isYoo(context)&&!methodAmountAllowed(snapshot.method,snapshot.amountKopecks)))conflict();
  const last=await tx.payment.findFirst({where:{orderId:row.id},orderBy:{attempt:'desc'},select:{attempt:true}});
  const id=randomUUID();
  const providerFields=isYoo(context)?{providerPaymentId:null,providerTest:true,providerRequest:yookassaRequest({id,orderId:row.id,...snapshot},context.config)}:{providerPaymentId:`fake:${id}`,scenario:input.scenario};
  const p=await tx.payment.create({data:{id,orderId:row.id,attempt:(last?.attempt??0)+1,...context.identity,...providerFields,idempotencyKey:input.operationId,...snapshot}});
  return record(tx,p,input.operationId,'CREATE',fingerprint,{status:'CREATED',source:'LOCAL',reason:'CREATED'},true);
}
// Session/guest possession is verified before and after acquiring the stock/order locks.
async function createBuyerAttempt(db,session,orderId,input,security,context,guestProof=null) {
  orderId=uuid(orderId);input=checkInput(input,context);
  if(!session?.id)reject(401);
  return transaction(db,async tx=>{
    await context.guard(tx);
    const fresh=await lockedSession(tx,session.id);
    const initial=await tx.order.findUnique({where:{id:orderId}});await checkOrderAccess(tx,initial,fresh,guestProof,security);
    await lockOperation(tx,input.operationId);await lockLogisticsOrder(tx,orderId);
    const row=await loadLogisticsOrder(tx,orderId);await checkOrderAccess(tx,row,fresh,guestProof,security);
    // All authorized sessions for this order use the same idempotency scope.
    return createLockedAttempt(tx,row,input,'buyer:'+orderId,context);
  });
}
async function createEmployeeAttempt(db,session,orderId,input,context) {
  orderId=uuid(orderId);input=checkInput(input,context);
  return inventoryTransaction(db,session,async(tx,actor)=>{
    await context.guard(tx);
    const ids=await branchIds(tx,actor);const initial=await loadAdminOrder(tx,actor,orderId,ids);if(!canManage(actor,ids,initial))reject(403);
    await lockOperation(tx,input.operationId);await lockLogisticsOrder(tx,orderId);
    const row=await loadLogisticsOrder(tx,orderId);if(!canManage(actor,ids,row))reject(403);
    return createLockedAttempt(tx,row,input,'employee:'+actor.id,context);
  });
}
async function withPayment(db,id,operationId,context,work) {
  id=uuid(id);operationId=uuid(operationId);
  return transaction(db,async tx=>{
    await context.guard(tx);await lockOperation(tx,operationId);
    const ref=await tx.payment.findUnique({where:{id},select:{orderId:true}});if(!ref)reject(404);
    await lockLogisticsOrder(tx,ref.orderId);
    const p=await tx.payment.findUniqueOrThrow({where:{id},include:{deliveryQuote:{select:{expiresAt:true}}}});
    if(!sameProvider(p,context))conflict();
    if(context.fence)await context.fence(tx);
    const prior=await tx.paymentCommand.findUnique({where:{id:operationId}});
    if(prior&&prior.paymentId!==id)conflict();
    return work(tx,p,prior,operationId);
  });
}
async function begin(db,id,operationId,context) {
  return withPayment(db,id,operationId,context,async(tx,p,prior,op)=>{
    const fp=hash(['BEGIN',p.id]);
    if(prior){if(!['SUBMIT','ABANDON','SUBMIT_NOOP'].includes(prior.action)||prior.fingerprint!==fp)conflict();return {payment:p,send:false};}
    if(p.status!=='CREATED')return {payment:await noop(tx,p,op,'SUBMIT_NOOP',fp),send:false};
    const time=await now(tx);
    // No external call has happened in CREATED. A stale/blocked unsubmitted attempt can be abandoned safely.
    if(p.reserveUntil<=time || p.deliveryQuote?.expiresAt<=time || await tx.orderIssue.count({where:{orderId:p.orderId,resolvedAt:null}})) {
      return {payment:await record(tx,p,op,'ABANDON',fp,{status:'CANCELLED',source:'LOCAL',reason:'NOT_SUBMITTED'}),send:false};
    }
    const submitted=await record(tx,p,op,'SUBMIT',fp,{status:'SUBMITTING',source:'LOCAL',reason:'SUBMITTING'});
    if(isYoo(context))await schedulePayment(tx,p.id,45000);
    return {payment:{...submitted,deliveryQuote:p.deliveryQuote},send:true};
  });
}
async function applyObservation(db,id,operationId,context,observation,error,baselineVersion) {
  return withPayment(db,id,operationId,context,async(tx,p,prior,op)=>{
    let {event,changes}=isYoo(context)?yookassaObservation(p,observation,op,error):{event:observationEvent(p,observation),changes:{}};
    const fp=hash(['RECOVER',p.id]);
    if(prior){if(!['OBSERVE','OBSERVE_NOOP'].includes(prior.action)||prior.fingerprint!==fp)conflict();return p;}
    if(terminalPayment(p.status))return noop(tx,p,op,'OBSERVE_NOOP',fp);
    if(!['SUBMITTING','PENDING','UNKNOWN'].includes(p.status))conflict();
    // A slow read or transport failure must not downgrade fresher evidence.
    // Matched terminal results may still resolve a newer nonterminal state.
    if(isYoo(context)&&p.version!==baselineVersion&&!terminalPayment(event.status)&&!changes.providerPaymentId)
      return noop(tx,p,op,'OBSERVE_NOOP',fp);
    if(changes.providerPaymentId&&await tx.payment.findFirst({where:{provider:p.provider,shopId:p.shopId,providerPaymentId:changes.providerPaymentId,id:{not:p.id}},select:{id:true}})){
      event={status:'UNKNOWN',source:'TRANSPORT',reason:'IDENTITY_CONFLICT'};changes={};
    }
    if(isYoo(context)&&context.fence&&!Object.keys(changes).length&&event.status===p.status){
      const last=await tx.paymentEvent.findUnique({where:{paymentId_version:{paymentId:p.id,version:p.version}}});
      if(last?.reason===event.reason&&last?.source===event.source&&(!event.providerEventId||last.providerEventId?.split(':').at(-1)===event.providerEventId.split(':').at(-1)))return p;
    }
    if(event.providerEventId){
      const existing=await tx.paymentEvent.findUnique({where:{paymentId_providerEventId:{paymentId:p.id,providerEventId:event.providerEventId}}});
      if(existing){if(Object.entries(event).some(([k,v])=>existing[k]!==v))conflict();return noop(tx,p,op,'OBSERVE_NOOP',fp);}
    }
    return record(tx,p,op,'OBSERVE',fp,event,false,changes);
  });
}
// Commit SUBMITTING before I/O, never hold database locks across an API call.
async function send(db,p,op,context,provider,kind,firstSentAt=p.updatedAt) {
  let observation,error;
  try {
    if(isYoo(context)&&kind==='submit'&&Date.now()>=Math.min(+p.reserveUntil,p.deliveryQuote?+p.deliveryQuote.expiresAt:Infinity,+firstSentAt+RETRY_WINDOW_MS))
      throw new Error('Submission window closed');
    observation=await provider[kind](p,context.signal);
  } catch(cause) { error=cause; }
  const applied=await applyObservation(db,p.id,kind==='submit'?derivedId(op):op,context,observation,error,p.version);
  if(error&&context.propagateTransportError)throw error;
  return applied;
}
async function submitPayment(db,id,operationId,context) {
  const provider=context.adapter(),op=uuid(operationId);id=uuid(id);
  const start=await begin(db,id,op,context);if(!start.send)return start.payment;
  return send(db,start.payment,op,context,provider,'submit');
}
async function recoverPayment(db,id,operationId,context) {
  const provider=context.adapter();id=uuid(id);operationId=uuid(operationId);
  const result=await withPayment(db,id,operationId,context,async(tx,p,prior,op)=>{
    const fp=hash(['RECOVER',p.id]);
    if(prior){
      const observed=['OBSERVE','OBSERVE_NOOP','RETRY_SUBMIT'].includes(prior.action)&&prior.fingerprint===fp;
      const submitted=['SUBMIT','ABANDON','SUBMIT_NOOP'].includes(prior.action)&&prior.fingerprint===hash(['BEGIN',p.id]);
      if(!observed&&!submitted)conflict();return {payment:p,done:true};
    }
    if(terminalPayment(p.status))return {payment:await noop(tx,p,op,'OBSERVE_NOOP',fp),done:true};
    if(p.status==='CREATED'||!isYoo(context)||p.providerPaymentId)return {payment:p,done:false};
    // With no external ID there is nothing to GET. Recover the exact original
    // POST only within the stored reserve and idempotence window, never with a new key.
    const submissions=await tx.paymentCommand.findMany({where:{paymentId:p.id,action:{in:['SUBMIT','RETRY_SUBMIT']}},orderBy:[{createdAt:'asc'},{id:'asc'}]});
    const first=submissions.find(c=>c.action==='SUBMIT'),last=submissions.at(-1),time=await now(tx);
    const completed=last&&await tx.paymentCommand.findUnique({where:{id:derivedId(last.id)}});
    const decision=retryDecision({time:+time,first:first?+first.createdAt:null,last:last?+last.createdAt:null,lastCompleted:!!completed,
      retryCount:submissions.filter(c=>c.action==='RETRY_SUBMIT').length,reserveUntil:+p.reserveUntil,quoteExpiresAt:p.deliveryQuote?+p.deliveryQuote.expiresAt:null,
      hasIssue:!!await tx.orderIssue.count({where:{orderId:p.orderId,resolvedAt:null}})});
    if(decision==='busy')return {payment:p,done:true};
    if(decision==='blocked'){
      if(p.status==='SUBMITTING')return {payment:await record(tx,p,op,'OBSERVE',fp,{status:'UNKNOWN',source:'TRANSPORT',reason:'TRANSPORT_ERROR'}),done:true};
      return {payment:await noop(tx,p,op,'OBSERVE_NOOP',fp),done:true};
    }
    await noop(tx,p,op,'RETRY_SUBMIT',fp);
    return {payment:p,done:false,retry:true,firstSentAt:first.createdAt};
  });
  const p=result.payment;if(result.done)return p;
  if(p.status==='CREATED')return submitPayment(db,id,operationId,context);
  return send(db,p,operationId,context,provider,result.retry?'submit':'get',result.firstSentAt);
}
export async function createPaymentAttempt(db,session,orderId,input,security,env=process.env,guestProof=null) {
  requireFakePayment(env);return createBuyerAttempt(db,session,orderId,input,security,fakeContext(env),guestProof);
}
export async function createAdminPaymentAttempt(db,session,orderId,input,env=process.env) {
  requireFakePayment(env);return createEmployeeAttempt(db,session,orderId,input,fakeContext(env));
}
export async function submitFakePayment(db,id,operationId,env=process.env) {
  requireFakePayment(env);return submitPayment(db,id,operationId,fakeContext(env));
}
export async function recoverFakePayment(db,id,operationId,env=process.env) {
  requireFakePayment(env);return recoverPayment(db,id,operationId,fakeContext(env));
}

// QA service factory intentionally has no wiring in server.js, routes or production
// configuration. All tests must supply an isolated transport and a local QA DB.
export function createYooKassaQaService(env,fetchImpl) {
  requireYooKassaQa(env);
  const config=yookassaConfig(env);
  if(config.secretKey!=='mock-yookassa-09.2'||fetchImpl===globalThis.fetch)throw new Error('Требуется имитация HTTP ЮKassa без реальных реквизитов.');
  const adapter=createYooKassaProvider(config,createYooKassaTransport(config,fetchImpl));
  const verifiedReads=new WeakSet();
  const context={identity:Object.freeze({provider:'YOOKASSA',shopId:config.shopId}),config,guard:tx=>assertYooKassaQaDatabase(tx,env),adapter:()=>adapter};
  return Object.freeze({
    create:(db,session,orderId,input,security,guestProof=null)=>createBuyerAttempt(db,session,orderId,input,security,context,guestProof),
    createAdmin:(db,session,orderId,input)=>createEmployeeAttempt(db,session,orderId,input,context),
    submit:(db,id,operationId)=>submitPayment(db,id,operationId,context),
    recover:(db,id,operationId)=>recoverPayment(db,id,operationId,context),
    // Only the isolated worker can invoke these methods with a verified API read.
    read:async(id,signal)=>{const observation=await adapter.read(id,signal);verifiedReads.add(observation);return observation;},
    list:query=>adapter.list(query),
    markUncertainFenced:(db,p,fence)=>applyObservation(db,p.id,randomUUID(),{...context,fence},null,null,p.version),
    recoverFenced:(db,id,operationId,fence,signal)=>recoverPayment(db,id,operationId,{...context,fence,signal,propagateTransportError:true}),
    observeFenced:async(db,id,requestedId,observation,fence,baselineVersion)=>{
      if(!verifiedReads.has(observation)||observation?.providerPaymentId!==requestedId)throw new Error('Unbound observation');
      return applyObservation(db,id,randomUUID(),{...context,fence},observation,null,baselineVersion);
    }
  });
}
