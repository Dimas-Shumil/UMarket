import {randomUUID} from 'node:crypto';
import {yookassaObservation,retryDecision} from './yookassa-policy.js';
import {yookassaId,providerError} from './yookassa-transport.js';
import {terminalPayment} from '../payment-policy.js';
import {assertTaskLease} from './payment-sync-queue.js';

export const manual=(code,paymentId)=>({status:'MANUAL_REVIEW',code,paymentId});
const done=paymentId=>({status:'DONE',paymentId});
const pending=(cfg,code)=>({status:'PENDING',delay:cfg.pendingInterval,code});
const retryable=new Set(['TIMEOUT','NETWORK_ERROR','RATE_LIMIT','PROVIDER_ERROR','NOT_FOUND','INVALID_RESPONSE','DATABASE_ERROR']);
export function failureResult(task,cfg,error,random=Math.random){
 const code=retryable.has(error?.providerCode)||['AUTH_ERROR','REQUEST_REJECTED','IDENTITY_CONFLICT'].includes(error?.providerCode)?error.providerCode:'DATABASE_ERROR';
 const failures=task.kind==='sync'?task.job.consecutiveFailures+1:task.job.attempts;
 if(!retryable.has(code)||failures>=cfg.maxRetries)return {...manual(code),failed:true,...(error?.retryAfterMs&&{delay:error.retryAfterMs})};
 const base=Math.min(cfg.backoffMax,cfg.backoffBase*2**Math.min(failures-1,20));
 return {status:'PENDING',code,failed:true,delay:Math.max(Math.min(cfg.backoffMax,Math.round(base*(0.8+0.2*random()))),error?.retryAfterMs??0)};
}
// Collect only matching internal identifiers. A complete scan is required before
// using a candidate, and absence is never evidence of a cancelled payment.
export async function discoverExternal(service,p,first,clock,cfg,signal){
 let cursor=null;const seen=new Set(),matches=new Set();
 const from=new Date(+first-5*60000),to=new Date(+clock+5*60000);
 for(let i=0;i<cfg.maxPages;i++){
  if(signal.aborted)throw providerError('TIMEOUT');
  const page=await service.list({from,to,cursor,signal});
  for(const item of page.items){
   if(item?.metadata?.payment_id!==p.id)continue;
   if(!yookassaId(item.id))return {code:'INVALID_RESPONSE'};
   matches.add(item.id);
  }
  if(matches.size>1)return {code:'AMBIGUOUS_EXTERNAL_ID'};
  if(!page.nextCursor)return {id:[...matches][0]??null};
  if(seen.has(page.nextCursor))return {code:'PAGINATION_LOOP'};
  seen.add(page.nextCursor);cursor=page.nextCursor;
 }
 return {code:'DISCOVERY_LIMIT'};
}

async function apply(db,service,task,p,externalId,observation,baseline){
 if(!p||p.provider!=='YOOKASSA'||p.providerTest!==true)return manual('UNKNOWN_PAYMENT');
 if(p.status==='CREATED')return manual('NOT_SUBMITTED',p.id);
 const {event}=yookassaObservation(p,observation,randomUUID());
 const fence=tx=>assertTaskLease(tx,task);
 const payment=await service.observeFenced(db,p.id,externalId,observation,fence,baseline);
 // A later validated terminal state is stronger than an older nonterminal read.
 if(event.reason==='MISMATCH'||(terminalPayment(payment.status)&&terminalPayment(event.status)&&payment.status!==event.status))return manual('FINANCIAL_CONFLICT',p.id);
 if(observation.providerStatus==='waiting_for_capture'&&!terminalPayment(payment.status))return manual('UNEXPECTED_CAPTURE',p.id);
 if(payment.providerPaymentId!==externalId)return manual('IDENTITY_CONFLICT',p.id);
 return {payment};
}
async function inspect(db,service,task,p,id,signal){
 const observation=await service.read(id,signal);
 // By-ID GET always validates the returned ID. Do not select a payment using
 // notification metadata; only use metadata from this authenticated API read.
 const local=p??await db.payment.findUnique({where:{id:observation.localPaymentId}});
 if(!local||local.shopId!==task.shopId||local.provider!=='YOOKASSA')return manual('UNKNOWN_PAYMENT');
 return apply(db,service,task,local,id,observation,p?.version??-1);
}
export async function reconcileTask(db,service,task,cfg,signal){
 if(task.kind==='inbox'){
  const p=await db.payment.findFirst({where:{provider:'YOOKASSA',shopId:task.shopId,providerPaymentId:task.job.providerPaymentId}});
  const result=await inspect(db,service,task,p,task.job.providerPaymentId,signal);
  return result.payment?done(result.payment.id):result;
 }
 const p=await db.payment.findUniqueOrThrow({where:{id:task.job.paymentId},include:{deliveryQuote:{select:{expiresAt:true}}}});
 if(p.provider!=='YOOKASSA'||p.shopId!==task.shopId||p.providerTest!==true)return manual('IDENTITY_CONFLICT');
 const [clock]=await db.$queryRaw`SELECT clock_timestamp() AS time`;
 const commands=await db.paymentCommand.findMany({where:{paymentId:p.id,action:{in:['SUBMIT','RETRY_SUBMIT']}},orderBy:[{createdAt:'asc'},{id:'asc'}]});
 const first=commands.find(c=>c.action==='SUBMIT'),last=commands.at(-1),expired=first&&+clock.time-+first.createdAt>=cfg.maxAgeHours*3600000;
 if(p.status==='CREATED'||(!first&&!terminalPayment(p.status)))return manual('NOT_SUBMITTED');
 if(p.providerPaymentId){
  // Terminal payments are read only when a new inbox signal explicitly wakes their job.
  const result=await inspect(db,service,task,p,p.providerPaymentId,signal);
  if(!result.payment)return result;
  return terminalPayment(result.payment.status)?done():expired?manual('OBSERVATION_AGE_LIMIT'):pending(cfg);
 }
 if(terminalPayment(p.status))return done();
 const found=await discoverExternal(service,p,first.createdAt,clock.time,cfg,signal);
 if(found.code){if(p.status==='SUBMITTING')await service.markUncertainFenced(db,p,tx=>assertTaskLease(tx,task));return manual(found.code);}
 if(found.id){
  const result=await inspect(db,service,task,p,found.id,signal);
  if(!result.payment)return result;
  return terminalPayment(result.payment.status)?done():expired?manual('OBSERVATION_AGE_LIMIT'):pending(cfg);
 }
 if(expired){if(p.status==='SUBMITTING')await service.markUncertainFenced(db,p,tx=>assertTaskLease(tx,task));return manual('OBSERVATION_AGE_LIMIT');}
 // Reuse the original 09.2 submission constraints and service, including its
 // command ledger, SQL checks, original request body and original idempotence key.
 const completed=last&&await db.paymentCommand.findFirst({where:{paymentId:p.id,action:'OBSERVE',createdAt:{gte:last.createdAt}}});
 const decision=retryDecision({time:+clock.time,first:+first.createdAt,last:+last.createdAt,lastCompleted:!!completed,
  retryCount:commands.filter(c=>c.action==='RETRY_SUBMIT').length,reserveUntil:+p.reserveUntil,
  quoteExpiresAt:p.deliveryQuote?+p.deliveryQuote.expiresAt:null,hasIssue:!!await db.orderIssue.count({where:{orderId:p.orderId,resolvedAt:null}})});
 if(decision==='blocked'){if(p.status==='SUBMITTING')await service.markUncertainFenced(db,p,tx=>assertTaskLease(tx,task));return manual('SUBMISSION_WINDOW_CLOSED');}
 if(decision==='busy')return pending(cfg);
 if(signal.aborted)throw providerError('TIMEOUT');
 const recovered=await service.recoverFenced(db,p.id,randomUUID(),tx=>assertTaskLease(tx,task),signal);
 if(terminalPayment(recovered.status))return done();
 const event=await db.paymentEvent.findUnique({where:{paymentId_version:{paymentId:p.id,version:recovered.version}}});
 if(event?.reason==='AUTH_ERROR'||event?.reason==='REQUEST_REJECTED'||event?.reason==='MISMATCH'||event?.reason==='IDENTITY_CONFLICT')return manual(event.reason);
 if(event?.observedProviderStatus==='waiting_for_capture')return manual('UNEXPECTED_CAPTURE');
 if(recovered.status==='UNKNOWN'&&retryable.has(event?.reason))throw providerError(event.reason);
 return pending(cfg);
}
