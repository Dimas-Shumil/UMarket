import {randomUUID} from 'node:crypto';
import {requireFiscalQa} from '../../config/fiscalization.js';
import {withFiscalLease} from './fiscal-sync-queue.js';
import {fiscalProvider} from './fiscal-provider.js';
import {fingerprint} from './fiscal-policy.js';
const error=code=>Object.assign(new Error('Mock fiscal response'),{code});
export function createMockFiscalProvider(db,env){
 requireFiscalQa(env);
 return fiscalProvider({kind:'MOCK',async observe(task,cfg){
  // Durable simulated provider evidence is committed before the response is delivered.
  const result=await withFiscalLease(db,env,task,async(tx,op,job)=>{
   if(fingerprint(op.request)!==op.fingerprint)throw error('INVALID_RESPONSE');
   const prior=await tx.fiscalCommand.findUnique({where:{operationId_action:{operationId:op.id,action:'MOCK_RESULT'}}});
   if(prior)return {response:prior.result,fresh:false,scenario:op.scenario};
   const [{now}]=await tx.$queryRaw`SELECT clock_timestamp() AS now`;
   if(now-op.createdAt>=cfg.window||job.attempts>cfg.maxAttempts)throw error('UNKNOWN_RESULT');
   if(op.scenario==='unknown')throw error('UNKNOWN_RESULT');
   if(job.attempts===1&&op.scenario==='rate_limit')throw error('RATE_LIMIT');
   if(job.attempts===1&&op.scenario==='server_error')throw error('PROVIDER_ERROR');
   const response={test:true,operationId:op.id,fingerprint:op.fingerprint,amountKopecks:op.amountKopecks.toString(),currency:op.currency,status:op.scenario==='reject'?'FAILED':'SUCCEEDED'};
   await tx.fiscalCommand.create({data:{id:randomUUID(),operationId:op.id,action:'MOCK_RESULT',fingerprint:op.fingerprint,result:response}});
   return {response,fresh:true,scenario:op.scenario};
  });
  if(result.fresh&&result.scenario==='lost_response')throw error('LOST_RESPONSE');
  if(result.fresh&&result.scenario==='pending')return {...result.response,status:'PENDING'};
  if(result.fresh&&result.scenario==='invalid_response')return {...result.response,amountKopecks:'0'};
  return result.response;
 }});
}
