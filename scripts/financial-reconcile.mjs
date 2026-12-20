import {loadEnv} from '../config/env.js';
import {assertFinancialQa,financialQa} from '../config/financial.js';
import {createDatabase} from '../lib/prisma.js';
import {localSnapshot} from '../services/financial/financial-reconciliation.service.js';
import {inspectPayment,jsonSafe} from '../services/financial/financial-policy.js';
import {inspectFakePayment} from '../services/financial/financial-provider-read.js';
let db;
try{
 const id=process.argv[2];if(process.argv.length!==3||! /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))throw Error('invalid ID');
 const env=loadEnv();if(!financialQa(env))throw Error('QA required');db=createDatabase(env);await db.connect();
 const result=await db.prisma.$transaction(async tx=>{
  await assertFinancialQa(tx,env);const [clock]=await tx.$queryRaw`SELECT transaction_timestamp() AS time`;
  const p=await localSnapshot(tx,id);
  if(p.provider!=='FAKE'&&!(p.provider==='YOOKASSA'&&p.providerTest===true))throw Error('not QA payment');
  const local={paymentId:p.id,version:p.version,observedAt:clock.time,scope:'LOCAL_HISTORY_ONLY',...inspectPayment(p,clock.time)};
  const provider=p.provider==='FAKE'?await inspectFakePayment(p,env):{complete:false,codes:['PROVIDER_NOT_CHECKED']};
  return jsonSafe({local,provider,mode:'QA_READ_ONLY',note:'Для сохранения аудита используйте раздел Финансы под OWNER.'});
 },{isolationLevel:'RepeatableRead'});
 console.log(JSON.stringify(result,null,2));
}catch{console.error('Финансовая сверка недоступна. Требуется UUID платежа и локальный QA.');process.exitCode=1;}
finally{await db?.disconnect();}
