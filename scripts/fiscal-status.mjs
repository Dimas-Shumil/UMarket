import {loadEnv} from '../config/env.js';
import {assertFiscalDatabase,requireFiscalQa} from '../config/fiscalization.js';
import {createDatabase} from '../lib/prisma.js';
let db;
try{
 const env={...process.env,...loadEnv()};requireFiscalQa(env);
 db=createDatabase(env);await db.connect();
 const data=await db.prisma.$transaction(async tx=>{await assertFiscalDatabase(tx,env);return {operations:await tx.fiscalOperation.groupBy({by:['status'],_count:{_all:true}}),jobs:await tx.fiscalSyncJob.groupBy({by:['status','lastErrorCode'],_count:{_all:true}})};});
 console.log(JSON.stringify(data,null,2));
}catch{console.error('Фискальная диагностика недоступна: требуется изолированная QA база.');process.exitCode=1;}
finally{await db?.disconnect();}
