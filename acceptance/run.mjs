import { historySnapshot,compareHistory,integrityCounts } from './helpers/integrity.mjs';
import { uiGroups,uiModes,uiCaseNames } from './ui-matrix.mjs';
import { validE2e } from './reporters/acceptance-report.mjs';
import { randomBytes } from 'node:crypto';
import { tradeGroups,legacyTradeGroups,tradeCases,tradeKey,tradePrefix } from './fixtures/trade-definitions.mjs';
import { beginVisitWindow, restoreVisitWindow } from './helpers/visit-window.mjs';
import { assertTradeQueue } from './helpers/trade-mail-guard.mjs';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, mkdir, rm, access, writeFile, copyFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'dotenv';
import { assertOtherDatabasesBlocked } from './database-guard.mjs';
import { scenarioPattern } from './helpers/scenario-accounts.mjs';
import { startGate } from './helpers/smtp-gate.mjs';
import { storagePaths,checkedDirectory } from './helpers/storage.mjs';
import { selectRun, runPrefix } from './fixtures/lifecycle.mjs';
import { acceptanceSettings, childEnvironment, assertDatabaseIdentity, BASE_URL, MAILPIT_URL } from './environment.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const playwright = resolve(root, 'node_modules/@playwright/test/cli.js');
const prisma = resolve(root, 'node_modules/prisma/build/index.js');
const config = resolve(root, 'acceptance/playwright.config.mjs');
const mode = process.argv[2];
let runtime, client, server, serverDone, gate, tradeManifestDir, reportDir, runDir;
const runId=mode==='acceptance'?process.argv[3]:randomBytes(16).toString('hex');
let beforeHistory;
const phases={guard:false,mailpit:false,migrations:false,fixtures:false,integrityBefore:false,integrityAfter:false,regression:false};
const childDone=new Map();
const children = new Set();
let interrupted = false;

function stopChildren() {
  interrupted = true;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
}
process.once('SIGINT', stopChildren);
process.once('SIGTERM', stopChildren);
function launch(file, args, env, cwd, capture = false, quiet = false) {
  if (interrupted) throw new Error('Запуск прерван.');
  const child = spawn(process.execPath, [file, ...args], { cwd, env, stdio: capture ? ['ignore','pipe',quiet?'ignore':'inherit'] : quiet?'ignore':'inherit', windowsHide: true });
  children.add(child);
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  // Avoid unhandled rejection while waiting for server readiness.
  done.catch(() => {});
  childDone.set(child,done);
  done.then(() => {children.delete(child);childDone.delete(child);}, () => {children.delete(child);childDone.delete(child);});
  return { child, done };
}
async function command(file, args, env, cwd) {
  const { done } = launch(file, args, env, cwd);
  const result = await done;
  if (result.code !== 0 || interrupted) throw new Error(`Команда ${args[0]} завершилась неуспешно (код ${result.code ?? result.signal}).`);
}
async function checkDatabase(url) {
  const { Client } = await import('pg');
  client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 5000, application_name: 'umarket-acceptance-guard' });
  client.on('error', () => { console.error('Соединение с PostgreSQL потеряно: приёмка прервана.'); stopChildren(); });
  await client.connect();
  const { rows } = await client.query(`SELECT current_database() AS database, current_user::text AS role,
    session_user::text AS session_role, host(inet_server_addr()) AS address, inet_server_port() AS port,
    EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid) AS owns_target,
    EXISTS(SELECT 1 FROM pg_database d WHERE d.datname<>current_database() AND d.datdba=r.oid) AS other_databases,
    EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS memberships,
    (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS privileged,
    EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.datname=current_database() AND a.pid<>pg_backend_pid()) AS other_sessions
    FROM pg_roles r WHERE r.rolname=current_user`);
  assertDatabaseIdentity(rows[0]);
  const { rows: locks } = await client.query('SELECT pg_try_advisory_lock(80601, 1) AS acquired');
  if (locks[0]?.acquired !== true) throw new Error('Другая приёмка уже использует эту базу.');
  console.log('PostgreSQL: отдельная локальная база и роль подтверждены.');
  await assertOtherDatabasesBlocked(client, url, connectionString => new Client({connectionString,connectionTimeoutMillis:5000,application_name:'umarket-acceptance-probe'}));
  const {rows:[guard]}=await client.query('SELECT pg_backend_pid() AS pid');
  return guard.pid;
}
async function checkMailpit(env) {
  const response = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=1`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok || !Array.isArray((await response.json()).messages)) throw new Error('Mailpit API недоступен.');
  const configResponse=await fetch(`${MAILPIT_URL}/api/v1/webui`,{redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!configResponse.ok)throw new Error('Mailpit API: не подтверждена конфигурация relay.');
  const ui=await configResponse.json();
  if(ui.MessageRelay?.Enabled!==false||ui.ChaosEnabled===true)throw new Error('Mailpit API: требуется отключённый relay и Chaos.');
  const { default: nodemailer } = await import('nodemailer');
  const { smtpSettings } = await import('../config/mail.js');
  const transport = nodemailer.createTransport(smtpSettings({ NODE_ENV: 'development' }, env));
  try { await transport.verify(); } finally { transport.close(); }
  console.log('Mailpit: локальные HTTP API и SMTP/Nodemailer доступны.');
}
async function startServer(env,quiet=false) {
  const running = launch(resolve(root, 'server.js'), [], env, runtime, true,quiet);
  server = running.child;serverDone=running.done;
  let output = '';
  let ready = false;
  server.stdout.on('data', chunk => {
    if(!quiet)process.stdout.write(chunk);
    output = (output + chunk.toString()).slice(-4096);
    if (output.includes('Сервер запущен: http://localhost:3001/')) ready = true;
  });
  // Check our own child readiness before accepting HTTP from that port.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (interrupted || server.exitCode !== null || server.signalCode !== null) throw new Error('Сервер приёмки не запустился или был остановлен.');
    if (ready) {
      try {
        const response = await fetch(`${BASE_URL}/api/health`, { redirect:'error', signal:AbortSignal.timeout(2000) });
        if (response.ok && (await response.json()).database === 'ok') return;
      } catch { /* bounded retry */ }
    }
    const exited = await Promise.race([running.done.then(() => true), delay(250, false)]);
    if (exited) throw new Error('Сервер приёмки завершился до готовности. Проверьте порт 3001.');
  }
  throw new Error('Сервер приёмки не стал готов за 60 секунд.');
}
async function stopChild(child,done){
  if(!child||!done)return;
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  if(!await Promise.race([done.then(()=>true,()=>true),delay(12000,false,{ref:false})])){
    child.kill('SIGKILL');if(!await Promise.race([done.then(()=>true,()=>true),delay(5000,false,{ref:false})]))throw new Error('ACCEPTANCE_PROCESS: дочерний процесс не завершился.');
  }
}
async function stopServer(){await stopChild(server,serverDone);server=undefined;serverDone=undefined;}
async function waitDatabaseIdle(){
  const end=Date.now()+15000;do{const {rows:[r]}=await client.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()');if(r.n===0)return;await delay(250);}while(Date.now()<end);
  throw new Error('ACCEPTANCE_PROCESS: подключения приёмки не закрылись.');
}
async function cleanup(){
  try{await Promise.all([...children].map(child=>stopChild(child,childDone.get(child))));if(gate){await gate.close();gate=undefined;}}
  catch{console.error('ACCEPTANCE_PROCESS: завершение дочерних процессов не подтверждено.');process.exitCode=1;}
  await client?.end().catch(()=>{});
  if(runtime)await rm(runtime,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>console.warn('Не удалось удалить временный каталог приёмки; рабочие uploads не затрагивались.'));
}
const authGroups=['customer-registration','customer-auth','customer-recovery','staff-auth','staff-auth-staff','staff-invitation','rate-limit'];
async function assertQueueSafe(){
 const {rows:[r]}=await client.query(`SELECT count(*)::int AS n FROM "OutboxMessage" o LEFT JOIN "AuthChallenge" c ON c.id::text=o."operationId" WHERE o.status IN ('PENDING','PROCESSING') AND (o.kind='AUTH_EMAIL' AND (c.id IS NULL OR c."targetEmail" !~ $1))`,[scenarioPattern]);
 if(r.n)throw new Error('ACCEPTANCE_MAIL: обнаружены посторонние активные почтовые задания. Операции запрещены.');
 // The worker uses the encrypted payload address, not targetEmail. Verify both before any server starts.
 const {rows}=await client.query(`SELECT o.payload,c."targetEmail" FROM "OutboxMessage" o JOIN "AuthChallenge" c ON c.id::text=o."operationId" WHERE o.status IN ('PENDING','PROCESSING') AND o.kind='AUTH_EMAIL'`);
 const {security}=await import('../config/auth.js');const crypto=security(process.env.AUTH_MASTER_KEY);
 for(const row of rows){let address;try{address=crypto.open(row.payload).address;}catch{throw new Error('ACCEPTANCE_MAIL: повреждённая активная почтовая нагрузка.');}if(address!==row.targetEmail||!new RegExp(scenarioPattern).test(address))throw new Error('ACCEPTANCE_MAIL: получатель активного задания не соответствует сценарию.');}

 await assertTradeQueue(client,crypto,{loadManifest:async run=>JSON.parse(await readFile(resolve(tradeManifestDir,run+'.json'),'utf8'))});
}
async function waitQueueIdle(){const end=Date.now()+90000;do{await assertQueueSafe();const {rows:[r]}=await client.query(`SELECT count(*)::int AS n FROM "OutboxMessage" WHERE status IN ('PENDING','PROCESSING') AND kind IN ('AUTH_EMAIL','ORDER_ACCOUNT_CLAIM')`);if(r.n===0)return;await delay(500);}while(Date.now()<end);throw new Error('ACCEPTANCE_MAIL: остались незавершённые почтовые задания. SMTP-отказ не включён.');}
async function runGroup(group,env,caseName){
 const reportName=caseName?`${group}-${caseName.toLowerCase()}`:group;
 const childEnv={...env,JM_ACCEPTANCE_GROUP:group,JM_ACCEPTANCE_REPORT_GROUP:reportName,JM_ACCEPTANCE_REPORT_DIR:reportDir,...(caseName&&(uiGroups.includes(group)?{JM_ACCEPTANCE_UI_CASE:caseName}:{JM_ACCEPTANCE_TRADE_CASE:caseName})),...(tradeGroups.includes(group)&&{ORDER_EMAIL_ENABLED:'1',FITTING_EMAIL_ENABLED:'1',CONSULTATION_EMAIL_ENABLED:'1'})};const sensitive=true;
 await assertQueueSafe();
 if(group==='mail'){gate=await startGate(runtime);childEnv.SMTP_PORT=String(gate.port);childEnv.JM_ACCEPTANCE_SMTP_GATE=gate.file;}
 try{
   await startServer(childEnv,sensitive);if(group==='mail')await waitQueueIdle();
   const reportPath=resolve(reportDir,reportName+'.json');
   const {done}=launch(playwright,['test','--config',config],childEnv,runtime,false,true);const result=await done;
   let report;try{report=JSON.parse(await readFile(reportPath,'utf8'));}catch{throw new Error(`ACCEPTANCE_REPORT: ${group}: безопасный отчёт не создан.`);}
   const legacy=await checkedDirectory(resolve(root,'tmp/acceptance-reports'));
   for(const ext of ['json','html']){const target=resolve(legacy,reportName+'.'+ext),temp=target+'.'+runId+'.tmp';await copyFile(resolve(reportDir,reportName+'.'+ext),temp,1);await rename(temp,target);}
   console.log(`QA ${group}: ${report.status}; проверок: ${report.tests.length}`);
   for(const row of report.tests){const failedWidths=(Array.isArray(row.viewports)?row.viewports:[]).filter(v=>v.status==='failed'&&[1920,1440,1280,768,390,360,320,1024,844].includes(v.width)).map(v=>v.width);console.log(`  ${row.status}: ${row.title}${row.failure?' — '+row.failure:''}${failedWidths.length?' [viewport: '+failedWidths.join(', ')+']':''}`);}
   if(uiGroups.includes(group)&&(report.globalErrors!==0||!report.tests.length)){
     const safeCategories=new Set(['FIXTURE_SIGNATURE','NO_TESTS_FOUND','UNKNOWN_FIXTURE','MODULE_LOAD','SYNTAX','RUNNER_ERROR']);
     const categories=Array.isArray(report.globalErrorCategories)?report.globalErrorCategories.filter(c=>safeCategories.has(c)):[];
     console.log('QA global errors: '+(Number.isSafeInteger(report.globalErrors)?report.globalErrors:0)+'; '+(categories.join(', ')||'NO_TEST_ROWS'));
     throw new Error(`ACCEPTANCE_RUNNER: ${group}: ошибка регистрации/запуска тестов. См. безопасный отчёт tmp/acceptance-reports/${reportName}.html.`);
   }
   if(result.code!==0||report.status!=='passed'||report.globalErrors!==0||!report.tests.length||report.tests.some(r=>r.status!=='passed')||(caseName&&(report.tests.length!==1||report.tests[0].status!=='passed'))||uiGroups.includes(group)&&!validE2e(report,{name:reportName,count:1,caseName})||interrupted)throw new Error(`ACCEPTANCE_TEST: ${group}: проверьте безопасный отчёт tmp/acceptance-reports/${reportName}.html.`);
 }finally{await stopServer();if(gate){await gate.close();gate=undefined;}await waitDatabaseIdle();}
}
async function main() {
  const selectedGroup=process.argv[3];
  const validArguments=process.argv.length===3&&mode!=='acceptance'||process.argv.length===4&&mode==='acceptance'&&/^[a-f0-9]{32}$/.test(runId??'')||(process.argv.length===4&&((mode==='auth'&&authGroups.includes(selectedGroup))||(mode==='trade'&&tradeGroups.includes(selectedGroup))||(mode==='ui'&&Object.values(uiCaseNames).some(cases=>cases.includes(selectedGroup)))));
  if (!validArguments || !['preflight','migrate','run','auth','mail','report','seed','seed-new','seed-check','trade','orders','logistics','fittings','consultations','account','collection','claims','security','concurrency','trade-check','acceptance',...Object.keys(uiModes)].includes(mode)) throw new Error('Допустимые режимы: preflight, migrate, run, auth [группа], mail, report, seed, seed-new, seed-check, trade [группа], orders, logistics, fittings, consultations, account, collection, claims, security, concurrency, trade-check, ui, responsive, a11y, navigation, browser, acceptance.');
  if (mode === 'report') {
    const report=resolve(root,'tmp/acceptance-reports/smoke.html');await access(report);
    console.log('Безопасный smoke-отчёт: '+report);
    console.log('Windows CMD: start "" "'+report+'"');
    return;
  }
  if(['acceptance','run','auth','mail','trade','orders','logistics','fittings','consultations','account','collection','claims','security','concurrency',...Object.keys(uiModes)].includes(mode)){
    const tmp=await checkedDirectory(resolve(root,'tmp'));const runs=await checkedDirectory(resolve(tmp,'acceptance-runs'));
    runDir=await checkedDirectory(resolve(runs,runId));const groups=await checkedDirectory(resolve(runDir,'groups'));reportDir=await checkedDirectory(resolve(groups,'e2e'));
  }
  if (Number(process.versions.node.split('.')[0]) !== 24 || Number(process.versions.node.split('.')[1]) < 7) throw new Error('Для приложения необходим Node.js 24 LTS (см. package.json).');
  const vars = parse(await readFile(resolve(root, '.env.acceptance')));
  const settings = acceptanceSettings(vars);
  runtime = await mkdtemp(resolve(tmpdir(), 'umarket-acceptance-'));
  await mkdir(resolve(runtime,'uploads'));
  const env = childEnvironment(settings, runtime);
  // PG client and all child processes use the sanitized environment, not .env
  // or Windows shell values. Child cwd is fresh, so dotenv finds no .env.
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  const guardPid=await checkDatabase(settings.databaseUrl);
  phases.guard=true;
  if(interrupted)throw new Error('Запуск прерван.');
  if(await restoreVisitWindow(client))console.log('QA VISIT: восстановлен часовой пояс после предыдущего прогона.');
  if (mode === 'migrate') {
    await command(prisma, ['migrate','deploy','--config',resolve(root,'prisma.config.ts')], env, runtime);
    await command(prisma, ['generate','--config',resolve(root,'prisma.config.ts')], env, runtime);
    return;
  }
  await checkMailpit(env);phases.mailpit=true;
  if (mode === 'preflight') return;
  await command(prisma, ['migrate','status','--config',resolve(root,'prisma.config.ts')], env, runtime);
  phases.migrations=true;
  const paths=await storagePaths(root);
  env.UPLOADS_DIR=paths.uploads;
  tradeManifestDir=resolve(paths.base,'trade-manifests');
  env.JM_ACCEPTANCE_GUARD_PID=String(guardPid);
  const task=resolve(root,'acceptance/fixtures/seed.mjs');
  if(!['run','auth','mail','trade','orders','logistics','fittings','consultations','account','collection','claims','security','concurrency','trade-check','acceptance',...Object.keys(uiModes)].includes(mode)){
    await command(task,[mode],env,runtime);
    return;
  }
  await command(task,['run-check'],env,runtime);
  phases.fixtures=true;
  const tradeTask=resolve(root,'acceptance/fixtures/trade-seed.mjs');
  if(mode==='trade-check'){await command(tradeTask,['check'],env,runtime);return;}
  const {rows}=await client.query('SELECT key, created_at AS \"createdAt\" FROM infrastructure_markers WHERE key LIKE $1 ORDER BY created_at DESC,key DESC',[runPrefix+'%']);
  const current=selectRun(rows);
  if(current?.state!=='READY')throw new Error('ACCEPTANCE_FIXTURES: нет готового набора.');
  env.JM_ACCEPTANCE_RUN_ID=current.runId;
  env.JM_ACCEPTANCE_MANIFEST=resolve(paths.manifests,current.runId+'.json');
  await access(playwright);
  console.log('QA RUN: '+runId);
  if(mode==='acceptance'||Object.hasOwn(uiModes,mode)){await command(tradeTask,['check'],env,runtime);beforeHistory=await historySnapshot(client,tradeManifestDir);await writeFile(resolve(runDir,'groups/integrity-before.json'),JSON.stringify(integrityCounts(beforeHistory),null,2));phases.integrityBefore=true;}
  const groups=mode==='acceptance'?['smoke',...authGroups,'mail',...tradeGroups,...uiGroups]:Object.hasOwn(uiModes,mode)?uiModes[mode]:mode==='auth'?(selectedGroup?[selectedGroup]:authGroups):mode==='mail'?['mail']:mode==='trade'?(selectedGroup?[selectedGroup]:legacyTradeGroups):mode==='orders'?['checkout','admin-orders','pickup']:mode==='logistics'?['delivery','transfers']:mode==='fittings'?['fittings']:mode==='consultations'?['consultations']:['account','collection','claims','security','concurrency'].includes(mode)?[mode]:['smoke',...authGroups,'mail',...tradeGroups];
  // Previous interrupted RUNNING markers are never reused; preserve history.
  await client.query(`UPDATE infrastructure_markers SET key=regexp_replace(key, ':RUNNING$', ':ABORTED') WHERE key LIKE $1 AND key LIKE '%:RUNNING'`,[tradePrefix+'%']);
  let uiFailed=false;
  try{for(const group of groups){console.log('QA group: '+group);if(uiGroups.includes(group)){for(const name of uiCaseNames[group]){if(mode==='ui'&&selectedGroup&&name!==selectedGroup)continue;if(interrupted)throw new Error('Запуск прерван.');console.log('QA UI: '+name);try{await runGroup(group,env,name);}catch(error){if(interrupted||!error.message?.startsWith('ACCEPTANCE_TEST:'))throw error;uiFailed=true;}}continue;}if(!tradeGroups.includes(group)){await runGroup(group,env);continue;}
    await assertQueueSafe();const id=randomBytes(16).toString('hex');await command(tradeTask,['seed',group,id],env,runtime);await waitDatabaseIdle();
    const childEnv={...env,JM_ACCEPTANCE_TRADE_ID:id,JM_ACCEPTANCE_TRADE_MANIFEST:resolve(paths.base,'trade-manifests',id+'.json')};
    const change=async(from,to)=>{const r=await client.query('UPDATE infrastructure_markers SET key=$2 WHERE key=$1',[tradeKey(id,group,from),tradeKey(id,group,to)]);if(r.rowCount!==1)throw new Error('ACCEPTANCE_TRADE: конфликт маркера.');};
    await change('READY','RUNNING');
    let passed=false;
    try{
      for(const name of Object.keys(tradeCases[group])){
        if(interrupted)throw new Error('Запуск прерван.');
        const window=await beginVisitWindow(client,id,group,name);
        if(window)console.log('QA VISIT: временное окно синтетического филиала; реальные часы сохранены.');
        try{await runGroup(group,childEnv,name);}
        finally{
          if(window){
            await waitDatabaseIdle();
            await restoreVisitWindow(client,window);
            console.log('QA VISIT: исходный часовой пояс восстановлен.');
          }
        }
      }
      passed=true;
    }finally{await change('RUNNING',passed?'COMPLETED':interrupted?'ABORTED':'FAILED');}
  }
  if(uiFailed)throw new Error('ACCEPTANCE_TEST: имеются неуспешные UI-проверки; см. безопасные отчёты.');
  phases.regression=true;
  }finally{if(phases.integrityBefore&&!interrupted){await command(tradeTask,['check'],env,runtime);const after=await historySnapshot(client,tradeManifestDir);compareHistory(beforeHistory,after);await writeFile(resolve(runDir,'groups/integrity-after.json'),JSON.stringify(integrityCounts(after),null,2));phases.integrityAfter=true;}}
  console.log('Выбранные группы E2E пройдены. Это не полная приёмка этапа 08.');
}
try { await main(); }
catch (error) {
  // Do not print connection strings, passwords or underlying driver messages.
  const safe = error?.code === 'ENOENT' ? 'Не найден файл или зависимость; проверьте .env.acceptance и npm install.' :
    error?.code ? `Ошибка окружения (${/^[A-Z0-9_]{1,30}$/.test(error.code) ? error.code : 'UNKNOWN'}).` :
    error?.message?.startsWith('ACCEPTANCE_') || /^(PostgreSQL:|Другая приёмка|Команда |Запуск прерван|Сервер приёмки|Допустимые режимы|Для приложения|Mailpit API)/.test(error?.message ?? '') ? error.message : 'Проверка окружения не выполнена. Проверьте локальный PostgreSQL и Mailpit.';
  console.error(safe); process.exitCode = 1;
} finally { await cleanup(); if (interrupted) process.exitCode = 1;
 if(runDir)await writeFile(resolve(runDir,'e2e-status.json'),JSON.stringify({runId,phases,interrupted,status:process.exitCode?'FAIL':'PASS'},null,2));
}
