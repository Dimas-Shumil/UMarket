import {createYooKassaQaService} from '../payment.service.js';
import {requireYooKassaQa,yookassaConfig,assertYooKassaQaDatabase} from '../../config/payment.js';
import {paymentSyncConfig} from '../../config/payment-sync.js';
import {claimTask,discoverPayments,finishTask} from './payment-sync-queue.js';
import {failureResult,reconcileTask} from './payment-reconciliation.service.js';
import {createWebhookReceiver} from './yookassa-webhook.service.js';

export function createPaymentSyncQa(db,env,fetchImpl,logger={error(){},info(){}}){
 requireYooKassaQa(env);
 const cfg=paymentSyncConfig(env),{shopId}=yookassaConfig(env);
 const service=createYooKassaQaService(env,fetchImpl);
 let stopped=false,running,timer,preferInbox=true;
 const active=new Set();
 const life=new AbortController();
 async function processOne(){
  if(stopped||!cfg.enabled)return false;
  const preferred=preferInbox;preferInbox=!preferInbox;
  const task=await claimTask(db,env,shopId,cfg,preferred);if(!task)return false;
  task.shopId=shopId;
  // Leave time for the transaction; an expired worker is fenced even when a
  // simulated transport ignores cancellation or the process is suspended.
  const signal=AbortSignal.any([life.signal,AbortSignal.timeout(cfg.lease-10000)]);
  let result;
  try{result=(task.kind==='inbox'&&task.job.attempts>cfg.maxRetries||task.kind==='sync'&&task.job.consecutiveFailures>=cfg.maxRetries)?{status:'MANUAL_REVIEW',code:'RETRY_LIMIT'}:await reconcileTask(db,service,task,cfg,signal);}
  catch(error){if(error?.providerCode==='LEASE_LOST'||life.signal.aborted)return true;result=failureResult(task,cfg,error);}
  if(life.signal.aborted)return true;
  try{await finishTask(db,env,task,result);}
  catch(error){if(error?.providerCode!=='LEASE_LOST')logger.error('Payment synchronization commit unavailable');}
  logger.info({kind:task.kind,status:result.status,code:result.code??null},'Payment synchronization result');
  return true;
 }
 function runOne(){const work=processOne();active.add(work);void work.then(()=>active.delete(work),()=>active.delete(work));return work;}
 function tick(){
  if(stopped||running||!cfg.enabled)return running;
  running=(async()=>{
   await discoverPayments(db,env,shopId,cfg.batch);
   let count=0;
   await Promise.all(Array.from({length:cfg.concurrency},async()=>{while(!stopped&&count<cfg.batch){count++;if(!await runOne())break;}}));
  })().catch(()=>logger.error('Payment synchronization unavailable')).finally(()=>{running=undefined;});
  return running;
 }
 return Object.freeze({
  webhook:cfg.webhook?Object.freeze({cfg,receive:createWebhookReceiver(db,env,shopId),trustProxy:env.TRUST_PROXY===1||env.TRUST_PROXY==='1'}):null,
  service,runOne,tick,
  async start(){await db.$transaction(tx=>assertYooKassaQaDatabase(tx,env));if(!cfg.enabled||timer||stopped)return;timer=setInterval(tick,cfg.interval);timer.unref();void tick();},
  async stop(){stopped=true;clearInterval(timer);life.abort();await running;await Promise.allSettled([...active]);}
 });
}
