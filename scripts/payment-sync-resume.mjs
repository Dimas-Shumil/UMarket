import {loadEnv} from '../config/env.js';
import {requireYooKassaQa,assertYooKassaQaDatabase} from '../config/payment.js';
import {createDatabase} from '../lib/prisma.js';
let database;
try{
 const env=loadEnv();requireYooKassaQa(env);
 database=createDatabase(env);await database.connect();
 await database.prisma.$transaction(async tx=>{
  await assertYooKassaQaDatabase(tx,env);
  await tx.$queryRaw`SELECT id FROM "PaymentSyncSlot" WHERE id=0 FOR UPDATE`;
  await tx.paymentSyncSlot.update({where:{id:0},data:{blockReason:null,blockedUntil:null}});
 });
 console.log('QA-синхронизация разблокирована. Операции, требующие проверки, не изменены.');
}catch{console.error('Разблокировка недоступна: требуется отдельная локальная QA база.');process.exitCode=1;}
finally{await database?.disconnect();}
