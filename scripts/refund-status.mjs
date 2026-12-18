import {loadEnv} from '../config/env.js';
import {assertRefundQa,refundsEnabled} from '../config/refund.js';
import {createDatabase} from '../lib/prisma.js';
let db;
try{
 const env=loadEnv();if(!refundsEnabled(env))throw Error('disabled');db=createDatabase(env);await db.connect();
 const data=await db.prisma.$transaction(async tx=>{
  await assertRefundQa(tx,env);
  const states=await tx.$queryRaw`SELECT refund_status(id) AS status,count(*)::text AS count FROM "Refund" GROUP BY 1 ORDER BY 1`;
  const jobs=await tx.refundSyncJob.groupBy({by:['reviewRequired'],_count:{_all:true}});
  return {states,jobs};
 });console.log(JSON.stringify(data,null,2));
}catch{console.error('Диагностика возвратов недоступна: требуется изолированная QA база.');process.exitCode=1;}
finally{await db?.disconnect();}
