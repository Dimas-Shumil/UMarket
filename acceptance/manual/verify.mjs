import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'dotenv';
import { acceptanceSettings, MAILPIT_URL } from '../environment.mjs';
import { historySnapshot, integrityCounts } from '../helpers/integrity.mjs';
import { checkedFile, digest, failure, fileHashes, identity, mailApi, pgClient, safeDirectory } from './guard.mjs';
import { root, local } from './run.mjs';

const expected = ['31c6fbd4885574296688074acd70ca62', '5e530bf2d265fc395bde445ae7c9d0b3'];
const officialRun = '025d0e081121b691931de23d542d0a2b';
const tables = ['Item','Reservation','Order','OrderItem','OfflineSale','Transfer','FittingRequest',
  'ConsultationRequest','AuditEvent','OutboxMessage','OrderItemMedia','OfflineSaleMedia','OrderItemDocument',
  'OfflineSaleDocument','User','Employee','EmployeeBranch','Branch','BranchHours','BranchContact','BranchService',
  'Product','ProductMedia','ItemMedia','ItemDocument','Asset','OrderAccountLink','OfflineSaleAccountLink'];

async function postgresSnapshot() {
  const vars = parse(await readFile(await checkedFile(path.resolve(root, '.env.acceptance'))));
  const { databaseUrl } = acceptanceSettings(vars);
  const { Client } = await import('pg');
  const client = pgClient(Client, databaseUrl, 'umarket-manual-readonly-audit', true);
  client.on('error', () => {});
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await identity(client, 'jewelry_market_acceptance', 5432);
    const dataRoot = path.resolve(root, 'tmp/acceptance-data');
    const history = await historySnapshot(client, path.join(dataRoot, 'trade-manifests'));
    if (history.bases.size !== 2 || expected.some(id => history.bases.get(id) !== 'READY') || history.trades.size !== 63) {
      throw failure('acceptance: ожидаются два исходных READY и 63 торговых маркера.');
    }
    const { rows: markers } = await client.query('SELECT key FROM infrastructure_markers ORDER BY key');
    const hashes = {};
    for (const table of tables) {
      const { rows } = await client.query(`SELECT encode(sha256(convert_to(to_jsonb(record_row)::text, 'UTF8')), 'hex') AS hash
        FROM "${table}" AS record_row ORDER BY 1`);
      hashes[table] = { count: rows.length, hash: digest(JSON.stringify(rows)) };
    }
    const files = await fileHashes(dataRoot);
    const fileNames = new Set(files.map(([name]) => name));
    if (expected.some(id => !fileNames.has('manifests/' + id + '.json'))) throw failure('нет исходных baseline manifests.');
    const reports = await fileHashes(path.resolve(root, 'tmp/acceptance-runs', officialRun));
    await client.query('COMMIT');
    return { counts: integrityCounts(history), markers, hashes, files: digest(JSON.stringify(files)),
      reports: digest(JSON.stringify(reports)) };
  } finally { await client.end().catch(() => {}); }
}

async function mailSnapshot() {
  const ids = new Set();
  for (let start = 0; start < 100000; start += 100) {
    const page = await mailApi(MAILPIT_URL, 'messages?limit=100&start=' + start);
    if (!Array.isArray(page.messages)) throw failure('неизвестный ответ Mailpit acceptance.');
    for (const message of page.messages) {
      if (typeof message.ID !== 'string' || ids.has(message.ID)) throw failure('Mailpit acceptance изменялся во время аудита.');
      ids.add(message.ID);
    }
    if (page.messages.length < 100) return { count: ids.size, hash: digest(JSON.stringify([...ids].sort())) };
  }
  throw failure('превышен предел чтения Mailpit acceptance.');
}

try {
  const [mode, phase, ...extra] = process.argv.slice(2);
  if (mode !== 'audit-acceptance' || !['before','after'].includes(phase) || extra.length) {
    throw failure('укажите audit-acceptance before или audit-acceptance after.');
  }
  for (const key of Object.keys(process.env)) if (/^(PG|DATABASE_URL|TEST_DATABASE_URL)/i.test(key)) delete process.env[key];
  const target = await safeDirectory(path.join(await safeDirectory(local), 'audit'), true);
  const baseline = path.join(target, 'before.json');
  const snapshot = { database: await postgresSnapshot(), mail: await mailSnapshot() };
  if (phase === 'after') {
    const previous = JSON.parse(await readFile(await checkedFile(baseline), 'utf8'));
    if (JSON.stringify(previous) !== JSON.stringify(snapshot)) throw failure('аудит обнаружил изменения. Остановите приёмку и установите их источник.');
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = phase === 'before' ? baseline : path.join(target, 'after-' + timestamp + '.json');
  await writeFile(file, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
  console.log(phase === 'before' ? 'Снимок acceptance записан.' : 'Снимок acceptance совпал.');
  console.log(JSON.stringify(snapshot.database.counts, null, 2));
} catch (error) {
  console.error(error?.message?.startsWith('MANUAL:') ? error.message :
    'MANUAL: аудит не подтверждён. Проверьте изолированное окно, файлы и доступность PostgreSQL/Mailpit acceptance.');
  process.exitCode = 1;
}
