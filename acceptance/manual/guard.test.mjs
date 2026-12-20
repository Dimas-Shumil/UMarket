import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, link, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appEnvironment, assertIdentity, blockOtherDatabases, checkedFile, manualSettings, checkQueue } from './guard.mjs';
import { baseline, scenarioDefinitions } from './data.mjs';

const user = 'jewelry_market_manual';
const host = '127.0.0.1';
const url = `postgresql://${user}:example-only@${host}:5433/${user}`;
const vars = { MANUAL_DATABASE_URL: url, MANUAL_AUTH_MASTER_KEY: 'a'.repeat(64) };

test('manual address, port and identity cannot be redirected', () => {
  for (const bad of [url.replace('5433', '5432'), url.replace(host, 'localhost'), url.replace(user, 'postgres'),
    url + '?options=-c', url + '#x', url.replace('example-only', 'CHANGE_ME')]) {
    assert.throws(() => manualSettings({ ...vars, MANUAL_DATABASE_URL: bad }));
  }
  assert.throws(() => manualSettings({ DATABASE_URL: url }));
  assert.equal(manualSettings(vars, true).port, 5434);
  const identity = { database: user, role: user, session_role: user, address: host, port: 5433,
    owns_target: true, other_databases: false, memberships: false, privileged: false, other_sessions: false };
  assert.doesNotThrow(() => assertIdentity(identity, user, 5433));
  for (const field of ['other_databases','memberships','privileged','other_sessions']) {
    assert.throws(() => assertIdentity({ ...identity, [field]: true }, user, 5433));
  }
});


test('subprocess uses the separate SMTP and strips inherited database configuration', () => {
  const env = appEnvironment(manualSettings(vars), '/manual/uploads', { PATH: 'os', PGOPTIONS: 'bad',
    ORDER_EMAIL_ENABLED: '0', SMTP_HOST: 'remote', NODE_OPTIONS: 'unsafe', DATABASE_URL: 'other' });
  assert.equal(env.DATABASE_URL, url);
  assert.equal(env.PATH, 'os');
  assert.equal(env.PGOPTIONS, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.SMTP_HOST, host);
  assert.equal(env.SMTP_PORT, '1027');
  assert.equal(env.ORDER_EMAIL_ENABLED, '1');
});

test('other database probes require explicit denial; active mail must be synthetic', async () => {
  const source = { query: async () => ({ rows: [{ datname: 'other' }] }) };
  const makeProbe = code => class {
    async connect() { if (code) throw Object.assign(new Error(), { code }); }
    async end() {}
  };
  await blockOtherDatabases(source, url, makeProbe('28000'));
  await assert.rejects(blockOtherDatabases(source, url, makeProbe('ETIMEDOUT')));
  await assert.rejects(blockOtherDatabases(source, url, makeProbe()));
  const queue = address => ({ query: async () => ({ rows: [{ payload: { address } }] }) });
  await checkQueue(queue('manual@example.test'), value => value);
  await assert.rejects(checkQueue(queue('manual@other.test'), value => value));
});

test('hard-linked files cannot become manual storage inputs', async () => {
  // Windows TEMP may be an 8.3 alias; create the test fixture under its canonical parent.
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'umarket-manual-guard-'));
  try {
    const file = path.join(dir, 'input');
    await writeFile(file, 'fixture');
    await checkedFile(file);
    await link(file, path.join(dir, 'hardlink'));
    await assert.rejects(checkedFile(file));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('manual baseline and scenario pool have independently reproducible identities', () => {
  const id = 'a'.repeat(32);
  const pool = scenarioDefinitions(id);
  assert.deepEqual(pool, scenarioDefinitions(id));
  assert.equal(pool.items.length, 30);
  assert.equal(pool.items.filter(item => item.id).length, 29);
  assert.equal(pool.items.find(item => item.alias === 'X02').photos, 1);
  assert.equal(pool.items.find(item => item.alias === 'X03').status, 'CREATE_IN_M09');
  assert.equal(scenarioDefinitions('b'.repeat(32), true).items.length, 6);
  assert.equal(baseline(id).items.length, 30);
  assert.equal(new Set([...pool.items, ...baseline(id).items].map(item => item.sku)).size, 60);
});
