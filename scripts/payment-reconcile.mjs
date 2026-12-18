import {loadEnv} from '../config/env.js';
import {requireYooKassaQa,assertYooKassaQaDatabase} from '../config/payment.js';
import {createDatabase} from '../lib/prisma.js';
import {acceptSignal} from '../services/payments/payment-sync-queue.js';
import {yookassaId} from '../services/payments/yookassa-transport.js';
let database;
try{
 const env=loadEnv();requireYooKassaQa(env);
 const [id,shop]=process.argv.slice(2);
 if(process.argv.length!==4||!yookassaId(id)||!/^\d{1,32}$/.test(shop))throw new Error('Invalid arguments');
 database=createDatabase(env);await database.connect();
 await acceptSignal(database.prisma,env,shop,id,'manual.reconcile',{manual:true});
 console.log('Задача QA-сверки сохранена. Проверку выполняет изолированный worker; деньги не списываются.');
}catch{console.error('Сверка недоступна: требуется QA база и внешний UUID, shopId.');process.exitCode=1;}
finally{await database?.disconnect();}
