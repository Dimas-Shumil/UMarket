import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptanceSettings, childEnvironment, assertDatabaseIdentity } from './environment.mjs';
const target = 'postgresql://jewelry_market_acceptance:qa%40pass@127.0.0.1:5432/jewelry_market_acceptance';
const key = 'a'.repeat(64);
const good = { ACCEPTANCE_DATABASE_URL: target, ACCEPTANCE_AUTH_MASTER_KEY: key };
test('requires explicit dedicated settings; never falls back to DATABASE_URL', () => {
  assert.equal(acceptanceSettings(good).databaseUrl, target);
  assert.throws(() => acceptanceSettings({ DATABASE_URL: target, ACCEPTANCE_AUTH_MASTER_KEY: key }));
  assert.throws(() => acceptanceSettings({ ...good, ACCEPTANCE_AUTH_MASTER_KEY: '' }));
});
test('rejects main, test, remote, privileged, alternate port and URL routing', () => {
  for (const bad of [target.replace(/acceptance$/, ''), target.replace(/acceptance$/, 'test'),
    target.replace('127.0.0.1', 'example.com'), target.replace('127.0.0.1', 'localhost'),
    target.replace('jewelry_market_acceptance:', 'postgres:'), target.replace(':5432/', ':5433/'),
    target + '?options=-c%20role=postgres', target + '#x', target.replace('qa%40pass', '')]) {
    assert.throws(() => acceptanceSettings({ ...good, ACCEPTANCE_DATABASE_URL: bad }));
  }
});
test('isolates SMTP, database, upload directory and process environment', () => {
  const env = childEnvironment(acceptanceSettings(good), './qa-runtime', {
    Path: 'os-path', DATABASE_URL: 'main', TEST_DATABASE_URL: 'test', SMTP_HOST: 'external', SMTP_PASS: 'secret',
    SMTP_USER: 'real@example.com', TO_EMAIL: 'real@example.com', NODE_ENV: 'production',
    NODE_OPTIONS: '--require bad', PGHOST: 'external', ORDER_EMAIL_ENABLED: '1', UPLOADS_DIR: 'uploads' });
  assert.equal(env.DATABASE_URL, target); assert.equal(env.NODE_ENV, 'development');
  assert.equal(env.SMTP_HOST, '127.0.0.1'); assert.equal(env.SMTP_PORT, '1026'); assert.equal(env.SMTP_PASS, '');
  assert.equal(env.TO_EMAIL, 'staff@example.test'); assert.equal(env.ORDER_EMAIL_ENABLED, '0');
  assert.equal(env.TEST_DATABASE_URL, undefined); assert.equal(env.Path, 'os-path');
  assert.equal(env.NODE_OPTIONS, undefined); assert.equal(env.PGHOST, undefined);
  assert.match(env.UPLOADS_DIR, /qa-runtime[/\\]uploads$/);
});
test('actual PostgreSQL identity must be unprivileged, dedicated and exclusive', () => {
  const row = { database: 'jewelry_market_acceptance', role: 'jewelry_market_acceptance', session_role: 'jewelry_market_acceptance', address: '127.0.0.1', port: 5432, owns_target: true, other_databases: false, memberships: false, privileged: false, other_sessions: false };
  assert.doesNotThrow(() => assertDatabaseIdentity(row));
  for (const [field, wrong] of Object.entries({ database:'jewelry_market',role:'postgres',session_role:'postgres',address:'10.0.0.1',port:5433,owns_target:false,other_databases:true,memberships:true,privileged:true,other_sessions:true })) {
    assert.throws(() => assertDatabaseIdentity({ ...row, [field]: wrong }));
  }
  assert.throws(() => assertDatabaseIdentity(null));
});
