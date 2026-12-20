import {loadEnv} from '../config/env.js';
import {assertFinancialQa,financialQa} from '../config/financial.js';
import {createDatabase} from '../lib/prisma.js';
import {monitorFinance} from '../services/financial/financial-monitoring.service.js';
let db;
try{
 const env=loadEnv();if(!financialQa(env))throw Error('QA required');db=createDatabase(env);await db.connect();
 await db.prisma.$transaction(tx=>assertFinancialQa(tx,env));
 const totals=await db.prisma.$queryRaw`SELECT mode,currency,kind,status,confirmed,count(DISTINCT id)::text AS operations,sum("amountKopecks")::text AS "amountKopecks" FROM "FinancialLedgerLine" GROUP BY mode,currency,kind,status,confirmed ORDER BY mode,currency,kind,status,confirmed`;
 console.log(JSON.stringify({mode:'QA_READ_ONLY',totals,jobs:await monitorFinance(db.prisma)},null,2));
}catch{console.error('Финансовый статус недоступен. Требуется локальный QA.');process.exitCode=1;}
finally{await db?.disconnect();}
