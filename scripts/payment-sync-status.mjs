import {loadEnv} from '../config/env.js';
import {requireYooKassaQa,assertYooKassaQaDatabase} from '../config/payment.js';
import {createDatabase} from '../lib/prisma.js';
let database;
try{
 const env=loadEnv();requireYooKassaQa(env);
 database=createDatabase(env);await database.connect();
 const data=await database.prisma.$transaction(async tx=>{
  await assertYooKassaQaDatabase(tx,env);
  const inbox=await tx.paymentWebhookInbox.groupBy({by:['status'],_count:{_all:true}});
  const jobs=await tx.paymentSyncJob.groupBy({by:['status','lastErrorCode'],_count:{_all:true}});
  const overdue=await tx.$queryRaw`SELECT count(*)::int AS count FROM "PaymentSyncJob" WHERE status='PROCESSING' AND "leaseUntil"<=clock_timestamp()`;
  const control=await tx.paymentSyncSlot.findUnique({where:{id:0},select:{blockReason:true,blockedUntil:true}});
  return {inbox,jobs,overdue:overdue[0].count,control};
 });console.log(JSON.stringify(data,null,2));
}catch{console.error('Диагностика недоступна: требуется отдельная локальная QA база.');process.exitCode=1;}
finally{await database?.disconnect();}
