import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { get } from 'node:http';
import path from 'node:path';

export const databaseName = 'jewelry_market_manual';
export const origin = 'http://127.0.0.1:3002';
export const mailbox = 'http://127.0.0.1:8027';
export const smtpPort = '1027';
export const staffEmail = 'manual-staff@example.test';
export const digest = value => createHash('sha256').update(value).digest('hex');
export const failure = message => new Error('MANUAL: ' + message);

export function manualSettings(vars, restore = false) {
  let url;
  try { url = new URL(vars.MANUAL_DATABASE_URL); }
  catch { throw failure('укажите MANUAL_DATABASE_URL.'); }
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '5433'
    || url.pathname !== '/' + databaseName || url.username !== databaseName
    || !url.password || url.password === 'CHANGE_ME' || url.search || url.hash) {
    throw failure('нужна БД и роль jewelry_market_manual на 127.0.0.1:5433 без параметров URL.');
  }
  if (!/^[a-f0-9]{64}$/i.test(vars.MANUAL_AUTH_MASTER_KEY ?? '')) {
    throw failure('MANUAL_AUTH_MASTER_KEY должен содержать 64 hex-символа.');
  }
  if (restore) url.port = '5434';
  return { url: url.href, key: vars.MANUAL_AUTH_MASTER_KEY, port: restore ? 5434 : 5433 };
}

const osOnly = new Set(['path','systemroot','windir','comspec','pathext','temp','tmp','tmpdir',
  'home','userprofile','localappdata','appdata','programdata','programfiles','programfiles(x86)',
  'systemdrive','homedrive','homepath','lang','lc_all']);

export function appEnvironment(settings, uploads, inherited = process.env) {
  return {
    ...Object.fromEntries(Object.entries(inherited).filter(([key]) => osOnly.has(key.toLowerCase()))),
    NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '3002', APP_URL: origin,
    TRUST_PROXY: '0', LOG_LEVEL: 'warn', CATALOG_DEMO: '0', DATABASE_URL: settings.url,
    AUTH_MASTER_KEY: settings.key, UPLOADS_DIR: uploads, SMTP_HOST: '127.0.0.1',
    SMTP_PORT: smtpPort, SMTP_SECURE: 'false', SMTP_USER: '', SMTP_PASS: '', TO_EMAIL: staffEmail,
    ORDER_EMAIL_ENABLED: '1', FITTING_EMAIL_ENABLED: '1', CONSULTATION_EMAIL_ENABLED: '1',
  };
}

export function assertIdentity(row, name, port, { exclusive = true } = {}) {
  if (row?.database !== name || row.role !== name || row.session_role !== name
    || row.address !== '127.0.0.1' || row.port !== port || !row.owns_target
    || row.other_databases !== false || row.memberships !== false || row.privileged !== false
    || (exclusive && row.other_sessions !== false)) {
    throw failure('не подтверждена идентичность или эксклюзивность PostgreSQL.');
  }
}

export function pgClient(Client, url, application_name, readOnly = false) {
  return new Client({ connectionString: url, application_name, connectionTimeoutMillis: 3500,
    statement_timeout: 15000, ...(readOnly && { options: '-c default_transaction_read_only=on' }) });
}

export async function identity(client, name, port, options) {
  const { rows } = await client.query(`SELECT current_database() AS database, current_user::text AS role,
    session_user::text AS session_role, host(inet_server_addr()) AS address, inet_server_port() AS port,
    EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid) AS owns_target,
    EXISTS(SELECT 1 FROM pg_database d WHERE d.datname<>current_database() AND d.datdba=r.oid) AS other_databases,
    EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS memberships,
    (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS privileged,
    EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.datname=current_database() AND a.pid<>pg_backend_pid()) AS other_sessions
    FROM pg_roles r WHERE r.rolname=current_user`);
  assertIdentity(rows[0], name, port, options);
}

export async function acquire(client) {
  const { rows: [row] } = await client.query('SELECT pg_try_advisory_lock(80601, 2) AS locked');
  if (!row?.locked) throw failure('ручной контур уже используется.');
}

export async function blockOtherDatabases(client, url, Client) {
  const { rows } = await client.query('SELECT datname FROM pg_database WHERE datallowconn AND datname<>current_database()');
  for (const { datname } of rows) {
    const target = new URL(url);
    target.pathname = '/' + encodeURIComponent(datname);
    const probe = pgClient(Client, target.href, 'umarket-manual-probe', true);
    try {
      await probe.connect();
      throw failure('роль ручного контура подключается к другой базе.');
    } catch (error) {
      if (!['28000', '42501'].includes(error?.code)) {
        throw failure('изоляция подключений к другим базам не подтверждена.');
      }
    } finally { await probe.end().catch(() => {}); }
  }
}

export async function safeDirectory(dir, create = false) {
  if (create) await mkdir(dir, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir, await realpath(dir))) {
    throw failure('небезопасный путь каталога.');
  }
  return dir;
}

export async function checkedFile(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || path.relative(file, await realpath(file))) {
    throw failure('небезопасный путь файла.');
  }
  return file;
}

export async function fileHashes(dir) {
  await safeDirectory(dir);
  const files = [];
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name);
    if ((await lstat(file)).isDirectory()) {
      for (const [nested, hash] of await fileHashes(file)) files.push([name + '/' + nested, hash]);
    } else files.push([name, digest(await readFile(await checkedFile(file)))]);
  }
  return files;
}

export function localJson(url) {
  return new Promise((resolve, reject) => {
    const req = get(url, { agent: false, signal: AbortSignal.timeout(6000) }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(failure('локальный HTTP-запрос вернул ошибку.'));
        return;
      }
      let body = '', bytes = 0;
      response.setEncoding('utf8');
      response.on('data', chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 8 * 1024 * 1024) response.destroy(failure('превышен размер ответа.'));
        else body += chunk;
      });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
  });
}

export async function mailApi(base, endpoint) {
  try { return await localJson(base + '/api/v1/' + endpoint); }
  catch { throw failure('не получен корректный ответ Mailpit API на ' + base + '.'); }
}

export async function checkMail(environment) {
  const settings = await mailApi(mailbox, 'webui');
  if (settings.MessageRelay?.Enabled !== false || settings.ChaosEnabled === true || settings.MessageForward?.Enabled === true) {
    throw failure('Mailpit требует отключённые relay, forwarding и Chaos.');
  }
  if (!Array.isArray((await mailApi(mailbox, 'messages?limit=1')).messages)) throw failure('ответ Mailpit не распознан.');
  const { default: nodemailer } = await import('nodemailer');
  const { smtpSettings } = await import('../../config/mail.js');
  const transport = nodemailer.createTransport(smtpSettings({ NODE_ENV: 'development' }, environment));
  try { await transport.verify(); }
  catch { throw failure('Nodemailer не подтвердил SMTP Mailpit на 127.0.0.1:1027.'); }
  finally { transport.close(); }
}

export async function checkQueue(client, decode) {
  const { rows } = await client.query(`SELECT payload FROM "OutboxMessage" WHERE status IN ('PENDING','PROCESSING')`);
  for (const { payload } of rows) {
    let address;
    try { address = decode(payload).address; } catch { throw failure('не удалось прочитать адрес активного задания.'); }
    if (typeof address !== 'string' || !/^[a-z0-9._+-]+@example\.test$/i.test(address)) {
      throw failure('в активной почтовой очереди есть внешний адрес.');
    }
  }
}
