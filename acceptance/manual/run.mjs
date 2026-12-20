import { spawn } from 'node:child_process';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {assertManualMigrationSet,manual404Record} from './diagnostics.mjs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'dotenv';
import { security } from '../../config/auth.js';
import { acquire, appEnvironment, blockOtherDatabases, checkedFile, checkMail, checkQueue,
  databaseName, failure, identity, localJson, manualSettings, origin, pgClient, safeDirectory } from './guard.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const local = path.resolve(root, '../UMarket-manual-local');

function assertPortFree() {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once('error', () => reject(failure('порт приложения 3002 занят.')));
    listener.listen({ host: '127.0.0.1', port: 3002, exclusive: true }, () => listener.close(resolve));
  });
}

function launch(file, args, env, cwd, capture = false) {
  const child = spawn(process.execPath, [file, ...args], { env, cwd, windowsHide: true,
    stdio: capture ? ['ignore','pipe','inherit'] : ['ignore','inherit','inherit'] });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  done.catch(() => {});
  return { child, done };
}

async function serve(running, signal, trace404 = false) {
  if (trace404) {
    const lines = createInterface({input:running.child.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{
      const record=manual404Record(line);
      if(record)console.log('QA HTTP 404 '+JSON.stringify(record));
    });
  }
  let ready = false, log = '';
  running.child.stdout.on('data', data => {
    log = (log + data.toString()).slice(-1024);
    if (log.includes('Сервер запущен: http://localhost:3002/')) ready = true;
  });
  const until = Date.now() + 45000;
  while (!signal.aborted && Date.now() < until) {
    if (ready) {
      const result = await localJson(origin + '/api/health').then(data => data.database === 'ok').catch(() => false);
      if (result) {
        console.log('Ручной контур готов. ' + origin);
        return running.done;
      }
    }
    if (await Promise.race([running.done.then(() => true), delay(200, false)])) break;
  }
  if (signal.aborted) return running.done;
  throw failure('сервер 3002 не стал готов.');
}

export async function main([requestedMode, arg, ...extra]) {
  const trace404 = requestedMode === 'serve-404';
  const mode = trace404 ? 'serve' : requestedMode;
  const modes = new Set(['preflight','migrate','seed','retest','verify','serve','credentials','verify-restore']);
  if (!modes.has(mode) || extra.length || (mode === 'credentials' ? !arg : arg !== undefined)) {
    throw failure('команды: preflight, migrate, seed, retest, verify, serve, serve-404, credentials <алиас>, verify-restore.');
  }
  if (mode === 'credentials' && !process.stdout.isTTY) throw failure('пароли доступны только в интерактивном терминале.');
  const current = process.versions.node.split('.').map(Number);
  if (current[0] !== 24 || current[1] < 7) throw failure('требуется Node.js 24.7–24.x.');
  const restore = mode === 'verify-restore';
  const readOnly = restore || mode === 'credentials';
  const configFile = await checkedFile(path.resolve(root, '.env.manual')).catch(error => {
    if (error.code === 'ENOENT') throw failure('создайте .env.manual по инструкции.');
    throw error;
  });
  const settings = manualSettings(parse(await readFile(configFile)), restore);
  await safeDirectory(local);
  const base = path.join(local, restore ? 'restore-data' : 'data');
  const appEnv = appEnvironment(settings, path.join(base, 'uploads'));
  if (trace404) Object.assign(appEnv,{JM_QA_404_TRACE:'1',LOG_LEVEL:'info'});
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, appEnv);
  const { Client } = await import('pg');
  const client = pgClient(Client, settings.url, 'umarket-manual-guard', readOnly);
  const control = new AbortController();
  let active, runtime, database;
  let disconnected = false;
  const stop = () => {
    control.abort();
    if (active?.child.exitCode === null && active.child.signalCode === null) active.child.kill();
  };
  client.on('error', () => { disconnected = true; stop(); });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const guard = async () => {
    if (control.signal.aborted) throw failure('запуск прерван.');
    await client.query('SELECT 1');
  };
  try {
    try { await client.connect(); }
    catch { throw failure('нет подключения к отдельному PostgreSQL на 127.0.0.1:' + settings.port + '.'); }
    await identity(client, databaseName, settings.port, { exclusive: mode !== 'credentials' });
    if (mode !== 'credentials') {
      await acquire(client);
      await blockOtherDatabases(client, settings.url, Client);
    }
    if (!restore && ['preflight','serve'].includes(mode)) {
      await assertPortFree();
      await checkMail(appEnv);
    }
    if (mode === 'preflight') {
      console.log('Ручной PostgreSQL 5433 изолирован. Порт 3002 свободен. Mailpit 8027/1027 доступен.');
      return;
    }
    runtime = await mkdtemp(path.join(tmpdir(), 'umarket-manual-'));
    const prisma = path.resolve(root, 'node_modules/prisma/build/index.js');
    const config = path.resolve(root, 'prisma.config.ts');
    if (mode === 'migrate') {
      for (const args of [['migrate','deploy'],['generate']]) {
        await guard();
        active = launch(prisma, [...args, '--config', config], appEnv, runtime);
        const result = await active.done;
        active = undefined;
        if (result.code !== 0 || control.signal.aborted) throw failure('Prisma завершилась с ошибкой.');
      }
      return;
    }
    const { rows } = await client.query(`SELECT migration_name, finished_at FROM "_prisma_migrations"
      WHERE rolled_back_at IS NULL`);
    const expected=(await readdir(path.resolve(root,'prisma/migrations'),{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name);
    assertManualMigrationSet(expected,rows.map(row=>row.finished_at ? row.migration_name : null));
    const { createDatabase } = await import('../../lib/prisma.js');
    const { credentials, pathsFor, seed, storage, verify } = await import('./seed.mjs');
    const dbEnv = { ...appEnv };
    if (readOnly) {
      const url = new URL(settings.url);
      url.searchParams.set('options', '-c default_transaction_read_only=on');
      dbEnv.DATABASE_URL = url.href;
    }
    database = createDatabase(dbEnv);
    await database.connect();
    const db = database.prisma;
    if (readOnly) {
      const [row] = await db.$queryRaw`SELECT current_setting('default_transaction_read_only') AS ro,
        inet_server_port() AS port`;
      if (row?.ro !== 'on' || row.port !== settings.port) throw failure('ожидалось подтверждённое соединение только на чтение.');
    }
    const paths = pathsFor(base);
    await storage(db, paths, settings.key, mode === 'seed');
    if (mode === 'seed' || mode === 'retest') {
      console.log(JSON.stringify(await seed(db, appEnv, paths, mode === 'seed' ? 'main' : 'retry', guard), null, 2));
      return;
    }
    if (mode === 'credentials') {
      const account = await credentials(db, paths, settings.key, arg);
      console.log(account.email + '\n' + account.password);
      return;
    }
    console.log(JSON.stringify(await verify(db, appEnv, paths), null, 2));
    if (mode !== 'serve') return;
    await database.disconnect();
    database = undefined;
    await checkQueue(client, security(settings.key).open);
    await guard();
    active = launch(path.resolve(root, 'server.js'), [], appEnv, runtime, true);
    const result = await serve(active, control.signal, trace404);
    if (disconnected || (!control.signal.aborted && result.code !== 0)) throw failure('ручной сервер неожиданно завершился.');
  } finally {
    stop();
    if (active) await Promise.race([active.done.catch(() => {}), delay(2500, undefined, { ref: false })]);
    await database?.disconnect().catch(() => {});
    await client.end().catch(() => {});
    if (runtime) await rm(runtime, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(error?.message?.startsWith('MANUAL:') ? error.message :
      'MANUAL: операция остановлена. Проверьте конфигурацию, миграции и состояние партии локально.');
    process.exitCode = 1;
  }
}
