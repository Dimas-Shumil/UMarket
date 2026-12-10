import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHealthHandler } from '../middleware/health.js';
import { createDatabaseConfig } from '../config/database.js';

function response() {
  return { headers: {}, setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

test('health handler: successful probe', async () => {
  const res = response();
  await createHealthHandler({ probe: async () => 1 })(null, res);
  assert.equal(res.code, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.deepEqual(res.body, { ok: true, service: 'jewelry-market', database: 'ok' });
});

test('health handler: rejection is sanitized and subsequent probe recovers', async () => {
  let calls = 0;
  const handler = createHealthHandler({ probe: async () => { if (++calls === 1) throw new Error('private database details'); } });
  const first = response(), next = response();
  await handler(null, first);
  assert.equal(first.code, 503);
  assert.deepEqual(first.body, { ok: false, service: 'jewelry-market', database: 'unavailable' });
  await handler(null, next);
  assert.equal(next.code, 200);
});

test('health handler: synchronous probe failure is also sanitized', async () => {
  const res = response();
  await createHealthHandler({ probe: () => { throw new Error('private'); } })(null, res);
  assert.equal(res.code, 503);
  assert.equal(res.body.database, 'unavailable');
});

test('health handler: single-flight timeout does not grow the database queue', async () => {
  let release, calls = 0;
  const stalled = new Promise((resolve) => { release = resolve; });
  const handler = createHealthHandler({ timeoutMs: 20, probe: () => { calls++; return stalled; } });
  const a = response(), b = response(), c = response();
  try {
    await Promise.all([handler(null, a), handler(null, b)]);
    await handler(null, c);
    assert.deepEqual([a.code, b.code, c.code], [503, 503, 503]);
    assert.equal(calls, 1);
  } finally { release(); }
  await new Promise((resolve) => setImmediate(resolve));
  const d = response();
  await handler(null, d);
  assert.equal(d.code, 200);
  assert.equal(calls, 2);
});

test('database pool configuration: environment, timeouts and service identity', () => {
  const env = { NODE_ENV: 'development', DATABASE_URL: 'postgresql://test:example@localhost/jewelry_market_test' };
  const development = createDatabaseConfig(env);
  const production = createDatabaseConfig({ ...env, NODE_ENV: 'production' });
  assert.equal(development.connectionString, env.DATABASE_URL);
  assert.equal(development.application_name, 'jewelry-market');
  assert.equal(development.options, '-c timezone=UTC');
  assert.equal(development.max, 10);
  assert.equal(production.max, 20);
  assert.equal(development.connectionTimeoutMillis, 10000);
  assert.equal(development.statement_timeout, 10000);
});


test('database configuration forces UTC without losing URL options or test schema', () => {
  const url = new URL('postgresql://test:example@localhost/jewelry_market_test?schema=public');
  url.searchParams.set('options', '-c timezone=Asia/Krasnoyarsk -c statement_timeout=5000');
  const config = createDatabaseConfig({ NODE_ENV: 'test', DATABASE_URL: url.toString() }, 'reservation_test');
  assert.equal(config.options, '-c timezone=Asia/Krasnoyarsk -c statement_timeout=5000 -c search_path=reservation_test -c timezone=UTC');
  assert.equal(new URL(config.connectionString).searchParams.get('options'), config.options);
  assert.equal(new URL(config.connectionString).searchParams.get('schema'), 'public');
  assert.throws(() => createDatabaseConfig({ DATABASE_URL: url.toString() }, 'unsafe schema'), /Invalid database schema/);
});
