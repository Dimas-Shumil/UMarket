import {loadEnv} from '../config/env.js';
import {refundsEnabled,assertRefundQa} from '../config/refund.js';
import {createDatabase} from '../lib/prisma.js';
let db;
try{
 const env=loadEnv();if(!refundsEnabled(env))throw Error('disabled');
 db=createDatabase(env);await db.connect();
 const result=await db.prisma.$transaction(async tx=>{
  await assertRefundQa(tx,env);
  return tx.$queryRaw`SELECT r.id, refund_status(r.id) AS status, (i."providerRefundId" IS NOT NULL) AS "identified",j."reviewRequired" FROM "Refund" r LEFT JOIN "RefundProviderIdentity" i ON i."refundId"=r.id LEFT JOIN "RefundSyncJob" j ON j."refundId"=r.id WHERE refund_status(r.id) NOT IN ('SUCCEEDED','CANCELLED') ORDER BY r."createdAt" LIMIT 100`;
 });
 console.log(JSON.stringify({mode:'READ_ONLY_QA',operations:result},null,2));
 console.log('Результаты сверяются владельцем в QA. Неопределённый возврат без идентификатора не отправляется повторно.');
}catch{console.error('Сверка возвратов недоступна.');process.exitCode=1;}
finally{await db?.disconnect();}
