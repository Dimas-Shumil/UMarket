import {randomUUID} from 'node:crypto';
import {assertFiscalDatabase} from '../../config/fiscalization.js';
import {transition,txOptions} from './fiscalization.service.js';
import {retryPolicy,terminal} from './fiscal-policy.js';
export const leaseLost=()=>Object.assign(new Error('Fiscal lease expired'),{code:'LEASE_LOST'});
export async function claimFiscal(db,env,cfg){
 return db.$transaction(async tx=>{
  await assertFiscalDatabase(tx,env);
  const [slot]=await tx.$queryRaw`SELECT id FROM "FiscalSyncSlot" WHERE id<=${cfg.concurrency} AND ("leaseUntil" IS NULL OR "leaseUntil"<=clock_timestamp()) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
  if(!slot)return null;
  const token=randomUUID();
  const [job]=await tx.$queryRaw`UPDATE "FiscalSyncJob" SET status='PROCESSING',attempts=attempts+1,"leaseToken"=${token}::uuid,"leaseUntil"=clock_timestamp()+${cfg.lease}::int*interval '1 millisecond'
   WHERE "operationId"=(SELECT "operationId" FROM "FiscalSyncJob" WHERE (status='PENDING' AND "nextAttemptAt"<=clock_timestamp()) OR (status='PROCESSING' AND "leaseUntil"<=clock_timestamp()) ORDER BY "nextAttemptAt","operationId" LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
  if(!job)return null;
  await tx.fiscalSyncSlot.update({where:{id:slot.id},data:{leaseToken:token,leaseUntil:job.leaseUntil}});
  return {slotId:slot.id,token,job};
 },txOptions);
}
export async function assertFiscalLease(tx,task){
 const [slot]=await tx.$queryRaw`SELECT id FROM "FiscalSyncSlot" WHERE id=${task.slotId} AND "leaseToken"=${task.token}::uuid AND "leaseUntil">clock_timestamp() FOR UPDATE`;
 if(!slot)throw leaseLost();
 const [job]=await tx.$queryRaw`SELECT * FROM "FiscalSyncJob" WHERE "operationId"=${task.job.operationId}::uuid AND status='PROCESSING' AND "leaseToken"=${task.token}::uuid AND "leaseUntil">clock_timestamp() FOR UPDATE`;
 if(!job)throw leaseLost();
 return job;
}
export async function withFiscalLease(db,env,task,fn){
 return db.$transaction(async tx=>{
  await assertFiscalDatabase(tx,env);
  const job=await assertFiscalLease(tx,task);
  await tx.$queryRaw`SELECT id FROM "FiscalOperation" WHERE id=${job.operationId}::uuid FOR UPDATE`;
  const op=await tx.fiscalOperation.findUniqueOrThrow({where:{id:job.operationId}});
  const result=await fn(tx,op,job);
  await assertFiscalLease(tx,task).catch(e=>{throw e;});
  return result;
 },txOptions);
}
export async function beginFiscal(db,env,task,cfg){
 return withFiscalLease(db,env,task,async(tx,op,job)=>{
  const [{now}]=await tx.$queryRaw`SELECT clock_timestamp() AS now`;
  if(terminal(op.status)||job.attempts>cfg.maxAttempts||now-op.createdAt>=cfg.window)return {op,blocked:true};
  if(op.status==='CREATED'){
   await tx.fiscalCommand.create({data:{id:randomUUID(),operationId:op.id,action:'SUBMIT',fingerprint:op.fingerprint}});
   op=await transition(tx,op,'SUBMITTING','SUBMIT');
  }
  return {op,blocked:false};
 });
}
export async function finishFiscal(db,env,task,cfg,result){
 return db.$transaction(async tx=>{
  await assertFiscalDatabase(tx,env);
  const job=await assertFiscalLease(tx,task);
  await tx.$queryRaw`SELECT id FROM "FiscalOperation" WHERE id=${job.operationId}::uuid FOR UPDATE`;
  let op=await tx.fiscalOperation.findUniqueOrThrow({where:{id:job.operationId}});
  if(result&&!terminal(op.status))op=await transition(tx,op,result.status,result.reason);
  const [{now}]=await tx.$queryRaw`SELECT clock_timestamp() AS now`;
  await assertFiscalLease(tx,task);
  const status=terminal(op.status)?'DONE':!result?'MANUAL_REVIEW':retryPolicy(job,op,cfg,now);
  await tx.fiscalSyncJob.update({where:{operationId:op.id},data:{status,leaseToken:null,leaseUntil:null,lastErrorCode:status==='DONE'?null:result?.reason??'RETRY_LIMIT',nextAttemptAt:new Date(+now+Math.min(300000,cfg.backoff*2**Math.min(job.attempts-1,8)))}});
  await tx.fiscalSyncSlot.update({where:{id:task.slotId},data:{leaseToken:null,leaseUntil:null}});
  return status;
 },txOptions);
}
