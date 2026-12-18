import {randomUUID} from 'node:crypto';
import {assertYooKassaQaDatabase} from '../../config/payment.js';

const txOptions={isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000};
export const leaseLost=()=>Object.assign(new Error('Payment synchronization lease expired'),{providerCode:'LEASE_LOST'});
export async function schedulePayment(tx,paymentId,delay=0){
 await tx.$executeRaw`INSERT INTO "PaymentSyncJob" ("paymentId","nextAttemptAt")
 VALUES (${paymentId}::uuid,clock_timestamp()+${delay}::int*interval '1 millisecond') ON CONFLICT ("paymentId") DO NOTHING`;
}
export async function discoverPayments(db,env,shopId,batch){
 return db.$transaction(async tx=>{
  await assertYooKassaQaDatabase(tx,env);
  return tx.$executeRaw`INSERT INTO "PaymentSyncJob" ("paymentId")
   SELECT p.id FROM "Payment" p WHERE p.provider='YOOKASSA' AND p."shopId"=${shopId}
   AND p."providerTest" IS TRUE AND p.status IN ('SUBMITTING','PENDING','UNKNOWN')
   AND NOT EXISTS(SELECT 1 FROM "PaymentSyncJob" j WHERE j."paymentId"=p.id)
   ORDER BY p."updatedAt",p.id LIMIT ${batch} ON CONFLICT DO NOTHING`;
 },txOptions);
}
export async function acceptSignal(db,env,shopId,externalId,eventType,{manual=false}={}){
 return db.$transaction(async tx=>{
  await assertYooKassaQaDatabase(tx,env);
  await tx.$executeRaw`INSERT INTO "PaymentWebhookInbox" (id,provider,"shopId","providerPaymentId","eventType")
   VALUES (${randomUUID()}::uuid,'YOOKASSA',${shopId},${externalId},${eventType})
   ON CONFLICT (provider,"shopId","providerPaymentId","eventType") DO UPDATE SET
   "receivedCount"=LEAST("PaymentWebhookInbox"."receivedCount"::bigint+1,2147483647)::int,
   "lastReceivedAt"=GREATEST("PaymentWebhookInbox"."lastReceivedAt",clock_timestamp()),
   status=CASE WHEN ${manual} AND "PaymentWebhookInbox".status<>'PROCESSING' THEN 'PENDING' ELSE "PaymentWebhookInbox".status END,
   "nextAttemptAt"=CASE WHEN ${manual} AND "PaymentWebhookInbox".status<>'PROCESSING' THEN clock_timestamp() ELSE "PaymentWebhookInbox"."nextAttemptAt" END,
   attempts=CASE WHEN ${manual} AND "PaymentWebhookInbox".status<>'PROCESSING' THEN 0 ELSE "PaymentWebhookInbox".attempts END`;
 },txOptions);
}

// All consumers take a global slot before a job; the claim transaction ends before HTTP.
export async function claimTask(db,env,shopId,cfg,preferInbox=true){
 return db.$transaction(async tx=>{
  await assertYooKassaQaDatabase(tx,env);
  const [control]=await tx.$queryRaw`SELECT "blockReason",("blockedUntil">clock_timestamp()) AS blocked FROM "PaymentSyncSlot" WHERE id=0 FOR UPDATE`;
  if(control?.blocked||control?.blockReason==='AUTH_ERROR')return null;
  const [slot]=await tx.$queryRaw`SELECT id FROM "PaymentSyncSlot" WHERE id>0 AND id<=${cfg.concurrency}
   AND ("leaseUntil" IS NULL OR "leaseUntil"<=clock_timestamp()) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
  if(!slot)return null;
  const token=randomUUID();
  const claimInbox=async()=>{const [job]=await tx.$queryRaw`UPDATE "PaymentWebhookInbox" SET status='PROCESSING',attempts=attempts+1,
    "leaseToken"=${token}::uuid,"leaseUntil"=clock_timestamp()+${cfg.lease}::int*interval '1 millisecond'
    WHERE id=(SELECT id FROM "PaymentWebhookInbox" WHERE "shopId"=${shopId} AND
    ((status='PENDING' AND "nextAttemptAt"<=clock_timestamp()) OR (status='PROCESSING' AND "leaseUntil"<=clock_timestamp()))
    ORDER BY "nextAttemptAt",id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;return job&&{kind:'inbox',job};};
  const claimSync=async()=>{const [job]=await tx.$queryRaw`UPDATE "PaymentSyncJob" SET status='PROCESSING',attempts=attempts+1,
    "consecutiveFailures"="consecutiveFailures"+CASE WHEN status='PROCESSING' THEN 1 ELSE 0 END,
    "leaseToken"=${token}::uuid,"leaseUntil"=clock_timestamp()+${cfg.lease}::int*interval '1 millisecond'
    WHERE "paymentId"=(SELECT j."paymentId" FROM "PaymentSyncJob" j JOIN "Payment" p ON p.id=j."paymentId"
    WHERE p."shopId"=${shopId} AND p.provider='YOOKASSA' AND ((j.status='PENDING' AND j."nextAttemptAt"<=clock_timestamp())
    OR (j.status='PROCESSING' AND j."leaseUntil"<=clock_timestamp())) ORDER BY j."nextAttemptAt",j."paymentId" LIMIT 1 FOR UPDATE OF j SKIP LOCKED) RETURNING *`;return job&&{kind:'sync',job};};
  const task=preferInbox?(await claimInbox()??await claimSync()):(await claimSync()??await claimInbox());
  if(!task)return null;
  await tx.$executeRaw`UPDATE "PaymentSyncSlot" SET "leaseToken"=${token}::uuid,"leaseUntil"=${task.job.leaseUntil} WHERE id=${slot.id}`;
  return {...task,slotId:slot.id,token};
 },txOptions);
}
export async function assertTaskLease(tx,task){
 const [slot]=await tx.$queryRaw`SELECT id FROM "PaymentSyncSlot" WHERE id=${task.slotId} AND "leaseToken"=${task.token}::uuid AND "leaseUntil">clock_timestamp() FOR UPDATE`;
 if(!slot)throw leaseLost();
 const rows=task.kind==='inbox'?await tx.$queryRaw`SELECT id FROM "PaymentWebhookInbox" WHERE id=${task.job.id}::uuid AND status='PROCESSING' AND "leaseToken"=${task.token}::uuid AND "leaseUntil">clock_timestamp() FOR UPDATE`:
 await tx.$queryRaw`SELECT "paymentId" FROM "PaymentSyncJob" WHERE "paymentId"=${task.job.paymentId}::uuid AND status='PROCESSING' AND "leaseToken"=${task.token}::uuid AND "leaseUntil">clock_timestamp() FOR UPDATE`;
 if(!rows.length)throw leaseLost();
}
export async function finishTask(db,env,task,result){
 return db.$transaction(async tx=>{
  await assertYooKassaQaDatabase(tx,env);
  await tx.$queryRaw`SELECT id FROM "PaymentSyncSlot" WHERE id=0 FOR UPDATE`;
  await assertTaskLease(tx,task);
  if(result.code==='AUTH_ERROR')await tx.paymentSyncSlot.update({where:{id:0},data:{blockReason:'AUTH_ERROR',blockedUntil:null}});
  else if(result.code==='RATE_LIMIT')await tx.$executeRaw`UPDATE "PaymentSyncSlot" SET "blockReason"='RATE_LIMIT',"blockedUntil"=GREATEST("blockedUntil",clock_timestamp()+${result.delay??60000}::int*interval '1 millisecond') WHERE id=0 AND "blockReason" IS DISTINCT FROM 'AUTH_ERROR'`;
  const next=await tx.$queryRaw`SELECT clock_timestamp() AS checked,(clock_timestamp()+${result.delay??0}::int*interval '1 millisecond') AS time`;
  const common={status:result.status,leaseToken:null,leaseUntil:null,lastErrorCode:result.code??null,nextAttemptAt:next[0].time};
  if(task.kind==='inbox'){
   await tx.paymentWebhookInbox.update({where:{id:task.job.id},data:{...common,...(result.paymentId&&{paymentId:result.paymentId})}});
   if(result.paymentId&&result.status==='DONE'){
    // Wake a queued payment without invalidating a concurrent claim. A new
    // revision makes that claim schedule one more verification on completion.
    await tx.$executeRaw`INSERT INTO "PaymentSyncJob" ("paymentId","nextAttemptAt") VALUES (${result.paymentId}::uuid,clock_timestamp())
    ON CONFLICT ("paymentId") DO UPDATE SET revision="PaymentSyncJob".revision+1,
    status=CASE WHEN "PaymentSyncJob".status='PROCESSING' THEN 'PROCESSING' ELSE 'PENDING' END,
    "manualReviewRequired"=false,"reviewReason"=NULL,"consecutiveFailures"=0,"nextAttemptAt"=clock_timestamp()`;
   }
  }else{
   const fresh=await tx.paymentSyncJob.findUniqueOrThrow({where:{paymentId:task.job.paymentId}});
   const changed=fresh.revision!==task.job.revision;
   const status=changed&&result.status!=='MANUAL_REVIEW'?'PENDING':result.status;
   await tx.paymentSyncJob.update({where:{paymentId:task.job.paymentId},data:{...common,status,
    nextAttemptAt:changed&&status==='PENDING'?new Date(0):common.nextAttemptAt,
    consecutiveFailures:result.failed?fresh.consecutiveFailures+1:0,lastCheckedAt:next[0].checked,
    manualReviewRequired:status==='MANUAL_REVIEW',reviewReason:status==='MANUAL_REVIEW'?result.code??'UNRESOLVED':null}});
  }
  await tx.paymentSyncSlot.update({where:{id:task.slotId},data:{leaseToken:null,leaseUntil:null}});
 },txOptions);
}
