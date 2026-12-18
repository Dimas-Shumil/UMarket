import {commercePolicy,isolatedPaymentTarget} from './commerce.js';
const invalid=()=>new Error('Некорректная или недоступная конфигурация фискализации 09.4A.');
function int(env,key,fallback,min,max){
 const s=String(env[key]??fallback),v=Number(s);
 if(!/^\d+$/.test(s)||!Number.isSafeInteger(v)||v<min||v>max)throw invalid();
 return v;
}
export function fiscalConfig(env=process.env){
 const mode=env.FISCALIZATION_MODE??'disabled',enabled=int(env,'FISCALIZATION_ENABLED',0,0,1)===1,sync=int(env,'FISCAL_SYNC_ENABLED',0,0,1)===1;
 if(!['disabled','mock'].includes(mode)||enabled!==(mode==='mock')||(sync&&!enabled))throw invalid();
 const cfg={mode,enabled,sync,lease:int(env,'FISCAL_SYNC_LEASE_MS',60000,1000,300000),batch:int(env,'FISCAL_SYNC_BATCH_SIZE',10,1,100),concurrency:int(env,'FISCAL_SYNC_CONCURRENCY',2,1,10),maxAttempts:int(env,'FISCAL_SYNC_MAX_ATTEMPTS',8,1,30),backoff:int(env,'FISCAL_SYNC_BACKOFF_MS',1000,100,60000),window:int(env,'FISCAL_SYNC_WINDOW_MS',3600000,1000,82800000)};
 if(enabled&&(process.env.NODE_ENV==='production'||env.NODE_ENV==='production'))throw invalid();
 return Object.freeze(cfg);
}
export function assertFiscalRuntimeDisabled(env=process.env){if(fiscalConfig(env).enabled)throw invalid();}
export function requireFiscalQa(env=process.env){
 const cfg=fiscalConfig(env),name=isolatedPaymentTarget(env),commerce=commercePolicy(env);
 if(!cfg.enabled||process.env.NODE_ENV!=='test'||process.env.JM_TEST_DB!=='1'||env.NODE_ENV!=='test'||commerce.COMMERCE_MODE!=='qa'||!commerce.ORDERS_ENABLED||!name||!name.endsWith('_test'))throw invalid();
 return name;
}
export async function assertFiscalDatabase(tx,env){
 const name=requireFiscalQa(env),[r]=await tx.$queryRaw`SELECT current_database() AS name, host(inet_server_addr()) AS address`;
 if(r?.name!==name||!['127.0.0.1','::1'].includes(r.address))throw invalid();
}
