import {fiscalConfig,requireFiscalQa} from '../../config/fiscalization.js';
import {discoverFiscalOperations} from './fiscalization.service.js';
import {claimFiscal,beginFiscal,finishFiscal} from './fiscal-sync-queue.js';
import {createMockFiscalProvider} from './mock-fiscal-provider.js';
import {observation} from './fiscal-policy.js';
const errors=new Set(['LOST_RESPONSE','RATE_LIMIT','PROVIDER_ERROR','INVALID_RESPONSE','UNKNOWN_RESULT']);
export function createFiscalWorker(db,env){
 requireFiscalQa(env);
 const cfg=fiscalConfig(env),provider=createMockFiscalProvider(db,env);
 let running,stopped=false;
 async function runOne(){
  if(stopped||!cfg.sync)return false;
  const task=await claimFiscal(db,env,cfg);if(!task)return false;
  try{
   const {op,blocked}=await beginFiscal(db,env,task,cfg);
   if(blocked){await finishFiscal(db,env,task,cfg,null);return true;}
   let result;
   try{result=observation(op,await provider.observe(task,cfg));}
   catch(e){if(!errors.has(e.code))throw e;result={status:'UNKNOWN',reason:e.code};}
   await finishFiscal(db,env,task,cfg,result);
  }catch(e){if(e.code!=='LEASE_LOST')throw e;}
  return true;
 }
 function tick(){
  if(stopped||!cfg.sync)return Promise.resolve();
  if(running)return running;
  running=(async()=>{await discoverFiscalOperations(db,env,cfg.batch);let count=0;await Promise.all(Array.from({length:cfg.concurrency},async()=>{while(!stopped&&count++<cfg.batch&&await runOne()){} }));})().finally(()=>{running=undefined;});
  return running;
 }
 return Object.freeze({runOne,tick,async stop(){stopped=true;await running;}});
}
