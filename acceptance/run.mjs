import { spawn } from 'node:child_process';
import { readFile, mkdtemp, mkdir, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'dotenv';
import { assertOtherDatabasesBlocked } from './database-guard.mjs';
import { storagePaths } from './helpers/storage.mjs';
import { selectRun, runPrefix } from './fixtures/lifecycle.mjs';
import { acceptanceSettings, childEnvironment, assertDatabaseIdentity, BASE_URL, MAILPIT_URL } from './environment.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const playwright = resolve(root, 'node_modules/@playwright/test/cli.js');
const prisma = resolve(root, 'node_modules/prisma/build/index.js');
const config = resolve(root, 'acceptance/playwright.config.mjs');
const mode = process.argv[2];
let runtime, client, server;
const children = new Set();
let interrupted = false;

function stopChildren() {
  interrupted = true;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
}
process.once('SIGINT', stopChildren);
process.once('SIGTERM', stopChildren);
function launch(file, args, env, cwd, capture = false) {
  if (interrupted) throw new Error('Запуск прерван.');
  const child = spawn(process.execPath, [file, ...args], { cwd, env, stdio: capture ? ['ignore','pipe','inherit'] : 'inherit', windowsHide: true });
  children.add(child);
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  // Avoid unhandled rejection while waiting for server readiness.
  done.catch(() => {});
  done.then(() => children.delete(child), () => children.delete(child));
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
  const { default: nodemailer } = await import('nodemailer');
  const { smtpSettings } = await import('../config/mail.js');
  const transport = nodemailer.createTransport(smtpSettings({ NODE_ENV: 'development' }, env));
  try { await transport.verify(); } finally { transport.close(); }
  console.log('Mailpit: локальные HTTP API и SMTP/Nodemailer доступны.');
}
async function startServer(env) {
  const running = launch(resolve(root, 'server.js'), [], env, runtime, true);
  server = running.child;
  let output = '';
  let ready = false;
  server.stdout.on('data', chunk => {
    process.stdout.write(chunk);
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
async function cleanup() {
  const pending = [...children];
  for (const child of pending) if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.all(pending.map(async child => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await Promise.race([new Promise(resolve => child.once('close', resolve)), delay(3000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }));
  await client?.end().catch(() => {});
  if (runtime) await rm(runtime, { recursive:true, force:true, maxRetries:3, retryDelay:200 }).catch(() => console.warn('Не удалось удалить временный каталог приёмки; рабочие uploads не затрагивались.'));
}
async function main() {
  if (process.argv.length !== 3 || !['preflight','migrate','run','report','seed','seed-new','seed-check'].includes(mode)) throw new Error('Допустимые режимы: preflight, migrate, run, report, seed, seed-new, seed-check.');
  if (mode === 'report') {
    await access(playwright);
    const env = childEnvironment({ databaseUrl:'', authKey:'' }, tmpdir());
    await command(playwright, ['show-report', resolve(root,'playwright-report'), '--host','127.0.0.1','--port','9323'], env, root);
    return;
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
  if(interrupted)throw new Error('Запуск прерван.');
  if (mode === 'migrate') {
    await command(prisma, ['migrate','deploy','--config',resolve(root,'prisma.config.ts')], env, runtime);
    await command(prisma, ['generate','--config',resolve(root,'prisma.config.ts')], env, runtime);
    return;
  }
  await checkMailpit(env);
  if (mode === 'preflight') return;
  await command(prisma, ['migrate','status','--config',resolve(root,'prisma.config.ts')], env, runtime);
  const paths=await storagePaths(root);
  env.UPLOADS_DIR=paths.uploads;
  env.JM_ACCEPTANCE_GUARD_PID=String(guardPid);
  const task=resolve(root,'acceptance/fixtures/seed.mjs');
  if(mode!=='run'){
    await command(task,[mode],env,runtime);
    return;
  }
  await command(task,['run-check'],env,runtime);
  const {rows}=await client.query('SELECT key, created_at AS \"createdAt\" FROM infrastructure_markers WHERE key LIKE $1 ORDER BY created_at DESC,key DESC',[runPrefix+'%']);
  const current=selectRun(rows);
  if(current?.state!=='READY')throw new Error('ACCEPTANCE_FIXTURES: нет готового набора.');
  env.JM_ACCEPTANCE_RUN_ID=current.runId;
  env.JM_ACCEPTANCE_MANIFEST=resolve(paths.manifests,current.runId+'.json');
  await access(playwright);
  await startServer(env);
  await command(playwright, ['test','--config',config], env, runtime);
  console.log('Smoke и fixtures-проверки выполнены. Это не полная приёмка этапа 08.');
}
try { await main(); }
catch (error) {
  // Do not print connection strings, passwords or underlying driver messages.
  const safe = error?.code === 'ENOENT' ? 'Не найден файл или зависимость; проверьте .env.acceptance и npm install.' :
    error?.code ? `Ошибка окружения (${/^[A-Z0-9_]{1,30}$/.test(error.code) ? error.code : 'UNKNOWN'}).` :
    error?.message?.startsWith('ACCEPTANCE_') || /^(PostgreSQL:|Другая приёмка|Команда |Запуск прерван|Сервер приёмки|Допустимые режимы|Для приложения|Mailpit API)/.test(error?.message ?? '') ? error.message : 'Проверка окружения не выполнена. Проверьте локальный PostgreSQL и Mailpit.';
  console.error(safe); process.exitCode = 1;
} finally { await cleanup(); if (interrupted) process.exitCode = 1; }
