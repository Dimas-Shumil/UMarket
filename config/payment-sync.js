const integer=(env,name,fallback,min,max)=>{
 const value=String(env[name]??fallback);
 if(!/^\d+$/.test(value)||!Number.isSafeInteger(+value)||+value<min||+value>max)throw new Error('Некорректная конфигурация синхронизации: '+name);
 return +value;
};
const flag=(env,name)=>integer(env,name,0,0,1)===1;
export function paymentSyncConfig(env=process.env){
 const cfg={
  webhook:flag(env,'YOOKASSA_WEBHOOK_ENABLED'),enabled:flag(env,'PAYMENT_SYNC_ENABLED'),
  interval:integer(env,'PAYMENT_SYNC_INTERVAL_MS',5000,100,60000),
  batch:integer(env,'PAYMENT_SYNC_BATCH_SIZE',10,1,100),
  concurrency:integer(env,'PAYMENT_SYNC_CONCURRENCY',2,1,10),
  maxRetries:integer(env,'PAYMENT_SYNC_MAX_RETRIES',8,1,30),
  backoffBase:integer(env,'PAYMENT_SYNC_BACKOFF_BASE_MS',5000,100,60000),
  backoffMax:integer(env,'PAYMENT_SYNC_BACKOFF_MAX_MS',300000,1000,3600000),
  lease:integer(env,'PAYMENT_SYNC_LEASE_MS',90000,60000,300000),
  pendingInterval:integer(env,'PAYMENT_SYNC_PENDING_INTERVAL_MS',60000,1000,3600000),
  maxAgeHours:integer(env,'PAYMENT_SYNC_MAX_AGE_HOURS',24,1,168),
  maxPages:integer(env,'PAYMENT_SYNC_DISCOVERY_MAX_PAGES',10,1,30),
  bodyLimit:integer(env,'YOOKASSA_WEBHOOK_BODY_LIMIT_BYTES',32768,1024,131072),
  rateLimit:integer(env,'YOOKASSA_WEBHOOK_RATE_LIMIT',120,1,10000),
  rateWindow:integer(env,'YOOKASSA_WEBHOOK_RATE_WINDOW_MS',60000,1000,3600000)
 };
 if(cfg.backoffBase>cfg.backoffMax)throw new Error('Некорректная задержка синхронизации');
 return Object.freeze(cfg);
}
