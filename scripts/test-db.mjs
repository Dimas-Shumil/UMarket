import { spawnSync } from 'node:child_process';
import { loadEnv } from '../config/env.js';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const safe=process.argv[2]==='--safe-report'&&/^[a-f0-9]{32}$/.test(process.argv[3]??'')&&process.argv.length===4;
if(process.argv.length!==2&&!safe){console.error('Некорректный режим test:db.');process.exit(2);}
const dir=safe?resolve('tmp/acceptance-runs',process.argv[3],'groups'):null;

process.env.NODE_ENV = 'test';
try { const env=loadEnv();
 {const url=new URL(env.DATABASE_URL);if(url.pathname!=='/jewelry_market_test'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.searchParams.has('options')||url.hash||url.searchParams.getAll('schema').length>1||[...url.searchParams.keys()].some(k=>k!=='schema')||url.searchParams.has('schema')&&url.searchParams.get('schema')!=='public')throw new Error('test DB guard');
  const {Client}=await import('pg');const client=new Client({connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:5000});await client.connect();try{const {rows:[r]}=await client.query('SELECT current_database() AS database, host(inet_server_addr()) AS address');if(r?.database!=='jewelry_market_test'||!['127.0.0.1','::1'].includes(r.address))throw new Error('test DB guard');}finally{await client.end();}
 }
}
catch (error) { console.error('QA DB: не подтверждена отдельная локальная jewelry_market_test.'); process.exit(2); }
const reporter=safe?['--test-reporter='+pathToFileURL(resolve('acceptance/reporters/safe-node-reporter.mjs')).href]:[];
async function record(result,name){if(!safe)return;try{const report=JSON.parse(result.stdout);await writeFile(resolve(dir,name+'.json'),JSON.stringify(report,null,2),{flag:'wx'});}catch{console.error('QA DB: безопасный отчёт не создан.');process.exit(1);}}
const result = spawnSync(process.execPath, ['--test', ...reporter, 'tests/database.test.mjs', 'tests/database-foundation.test.mjs', 'tests/account-sessions.test.mjs', 'tests/catalog-database.test.mjs', 'tests/shopping-database.test.mjs', 'tests/admin-staff.test.mjs', 'tests/admin-employees-database.test.mjs', 'tests/branches-database.test.mjs', 'tests/admin-catalog-database.test.mjs', 'tests/media-database.test.mjs', 'tests/item-intake-database.test.mjs', 'tests/trade-consistency.test.mjs', 'tests/transfer-database.test.mjs', 'tests/order-database.test.mjs', 'tests/fitting-database.test.mjs'], {
  env: { ...process.env, JM_TEST_DB: '1' }, stdio: safe?['ignore','pipe','ignore']:'inherit',encoding:'utf8',maxBuffer:16*1024*1024,
});
await record(result,'database');
if(result.status!==0)process.exitCode=result.status??1;
else {
  const extra=spawnSync(process.execPath,['--test',...reporter,'--test-concurrency=1','tests/concurrency-database.test.mjs','tests/mail-concurrency-database.test.mjs','tests/payment-database.test.mjs','tests/yookassa-database.test.mjs','tests/payment-sync-database.test.mjs','tests/fiscalization-database.test.mjs','tests/fulfillment-database.test.mjs','tests/refund-database.test.mjs'],{env:{...process.env,JM_TEST_DB:'1'},stdio:safe?['ignore','pipe','ignore']:'inherit',encoding:'utf8',maxBuffer:16*1024*1024});
  await record(extra,'database-extra');
  process.exitCode=extra.status??1;
}
