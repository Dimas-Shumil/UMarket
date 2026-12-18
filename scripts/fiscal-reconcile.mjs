import {loadEnv} from '../config/env.js';
import {requireFiscalQa,fiscalConfig} from '../config/fiscalization.js';
import {createDatabase} from '../lib/prisma.js';
import {createFiscalWorker} from '../services/fiscalization/fiscal-sync-worker.js';
let db,worker;
try{
 const env={...process.env,...loadEnv()};requireFiscalQa(env);
 if(!fiscalConfig(env).sync)throw new Error('Disabled');
 db=createDatabase(env);await db.connect();
 worker=createFiscalWorker(db.prisma,env);await worker.tick();
 console.log('QA: обработан очередной пакет фискальных задач. Для проверки используйте fiscal:status.');
}catch{console.error('Фискальная сверка недоступна.');process.exitCode=1;}
finally{await worker?.stop();await db?.disconnect();}
