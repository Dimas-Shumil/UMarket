import { resolve } from 'node:path';

export const DATABASE = 'jewelry_market_acceptance';
export const ROLE = 'jewelry_market_acceptance';
export const BASE_URL = 'http://127.0.0.1:3001';
export const MAILPIT_URL = 'http://127.0.0.1:8026';
export const SMTP_PORT = '1026';

// Fail closed. Never accept the ordinary DATABASE_URL, a remote host, a
// privileged login, or URL options that could alter PostgreSQL routing.
export function acceptanceSettings(vars) {
  const fail = () => { throw new Error('ACCEPTANCE_DATABASE_URL: требуется отдельная локальная база и роль jewelry_market_acceptance (127.0.0.1:5432), без параметров URL.'); };
  let url;
  try { url = new URL(vars.ACCEPTANCE_DATABASE_URL); } catch { fail(); }
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '5432' ||
      url.pathname !== `/${DATABASE}` || url.username !== ROLE || !url.password || url.password === 'CHANGE_ME' || url.search || url.hash) fail();
  if (!/^[a-f0-9]{64}$/i.test(vars.ACCEPTANCE_AUTH_MASTER_KEY ?? '')) {
    throw new Error('ACCEPTANCE_AUTH_MASTER_KEY: отдельный постоянный ключ, 64 hex-символа.');
  }
  return Object.freeze({ databaseUrl: url.href, authKey: vars.ACCEPTANCE_AUTH_MASTER_KEY });
}

// Only OS variables required to launch local processes are inherited. In
// particular, no inherited PG*, SMTP*, NODE_OPTIONS or application secrets.
const osKeys = new Set(['path','systemroot','windir','comspec','pathext','temp','tmp','tmpdir','home','userprofile','localappdata','appdata','programdata','programfiles','programfiles(x86)','systemdrive','homedrive','homepath','lang','lc_all']);
export function childEnvironment(settings, runtime, inherited = process.env) {
  const os = Object.fromEntries(Object.entries(inherited).filter(([key]) => osKeys.has(key.toLowerCase())));
  return {
    ...os, NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '3001', APP_URL: BASE_URL,
    TRUST_PROXY: '0', LOG_LEVEL: 'warn', CATALOG_DEMO: '0',
    DATABASE_URL: settings.databaseUrl, AUTH_MASTER_KEY: settings.authKey,
    UPLOADS_DIR: resolve(runtime, 'uploads'),
    SMTP_HOST: '127.0.0.1', SMTP_PORT, SMTP_SECURE: 'false', SMTP_USER: '', SMTP_PASS: '',
    TO_EMAIL: 'staff@example.test', ORDER_EMAIL_ENABLED: '0', FITTING_EMAIL_ENABLED: '0', CONSULTATION_EMAIL_ENABLED: '0',
    JM_ACCEPTANCE_RUN: '1',
  };
}

export function assertDatabaseIdentity(row) {
  if (!row || row.database !== DATABASE || row.role !== ROLE || row.session_role !== ROLE ||
      row.address !== '127.0.0.1' || row.port !== 5432 || row.owns_target !== true ||
      row.other_databases !== false || row.memberships !== false || row.privileged !== false || row.other_sessions !== false) {
    throw new Error('PostgreSQL: не подтверждена изоляция выделенной базы/роли или база уже используется. Операции запрещены.');
  }
}
