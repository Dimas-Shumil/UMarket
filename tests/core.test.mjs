import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import express from 'express';
import { parseEnv, validateTestDatabase } from '../config/env.js';
import { createDatabaseConfig } from '../config/database.js';
import { createLogger } from '../lib/logger.js';
import { createApp } from '../app.js';

const url = 'postgresql://dev:example@localhost:5432/jewelry_market';
const testUrl = 'postgresql://test:example@localhost:5432/jewelry_market_test';
const env = { NODE_ENV: 'test', APP_URL: 'http://localhost:3000', PORT: 3000, TRUST_PROXY: 0, LOG_LEVEL: 'silent' };

test('configuration defaults and explicit numeric port and proxy', () => {
  const defaults = parseEnv({ DATABASE_URL: url });
  assert.equal(defaults.PORT, 3000);
  assert.equal(defaults.TRUST_PROXY, 0);
  assert.equal(defaults.NODE_ENV, 'development');
  const config = parseEnv({ DATABASE_URL: url, PORT: '4567', TRUST_PROXY: '1' });
  assert.equal(config.PORT, 4567);
  assert.equal(config.TRUST_PROXY, 1);
  assert.equal(createDatabaseConfig(config).connectionString, url);
  assert.ok(Object.isFrozen(config));
});

test('invalid environment and credentials are not exposed in error messages', () => {
  for (const input of [{}, { DATABASE_URL: 'PRIVATE_TOKEN' }, { DATABASE_URL: url, PORT: '99999' }, { DATABASE_URL: url, TRUST_PROXY: 'true' }, { DATABASE_URL: url, NODE_ENV: 'other' }, { DATABASE_URL: url, LOG_LEVEL: 'foo' }, { DATABASE_URL: url, APP_URL: 'https://example.com/abc' }, { DATABASE_URL: url, NODE_ENV: 'production' }]) {
    assert.throws(() => parseEnv(input), (error) => !error.message.includes('PRIVATE_TOKEN') && !error.message.includes(url));
  }
  assert.equal(parseEnv({ DATABASE_URL: url, NODE_ENV: 'production', APP_URL: 'https://shop.example' }).NODE_ENV, 'production');
});

test('test database must be explicit, isolated and use _test suffix', () => {
  assert.throws(() => parseEnv({ NODE_ENV: 'test', DATABASE_URL: url }));
  assert.throws(() => validateTestDatabase(url, url));
  assert.throws(() => validateTestDatabase(testUrl, testUrl));
  assert.throws(() => validateTestDatabase(testUrl, testUrl.replace('localhost', 'different-host')));
  assert.equal(parseEnv({ NODE_ENV: 'test', DATABASE_URL: url, TEST_DATABASE_URL: testUrl }).DATABASE_URL, testUrl);
});

async function fixture(t, options = {}) {
  const apiRouter = express.Router();
  apiRouter.post('/fixture', (req, res) => res.json({ value: req.body?.value }));
  apiRouter.get('/failure', async () => { throw new Error('PRIVATE_TOKEN'); });
  const server = createApp({ env, probe: async () => 1, apiRouter, ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); }));
  return (path, init) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, init);
}
const post = (body, type = 'application/json', origin = env.APP_URL) => ({ method: 'POST', headers: { 'content-type': type, origin }, body });

test('JSON and urlencoded forms parse correctly', async (t) => {
  const request = await fixture(t);
  for (const init of [post('{"value":"ok"}'), post('value=ok', 'application/x-www-form-urlencoded')]) {
    const response = await request('/fixture', init);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { value: 'ok' });
  }
});

test('invalid JSON, oversized JSON and forms return safe errors', async (t) => {
  const request = await fixture(t);
  for (const [init, status, code] of [[post('{PRIVATE_TOKEN'), 400, 'INVALID_JSON'], [post(JSON.stringify({ value: 'a'.repeat(1024 * 1024) })), 413, 'PAYLOAD_TOO_LARGE'], [post('value=' + 'a'.repeat(256 * 1024), 'application/x-www-form-urlencoded'), 413, 'PAYLOAD_TOO_LARGE']]) {
    const response = await request('/fixture', init);
    assert.equal(response.status, status);
    const body = await response.text();
    assert.equal(JSON.parse(body).error.code, code);
    assert.doesNotMatch(body, /PRIVATE_TOKEN/);
  }
});

test('CSRF baseline denies cross-site and missing-origin unsafe requests', async (t) => {
  const request = await fixture(t);
  for (const init of [post('{}', 'application/json', 'https://other.invalid'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }, { ...post('{}'), headers: { ...post('{}').headers, 'sec-fetch-site': 'cross-site' } }]) {
    const response = await request('/fixture', init);
    assert.equal(response.status, 403);
  }
});

test('central error handler hides raw errors and logs no credentials or query values', async (t) => {
  let logs = '';
  const destination = new Writable({ write(chunk, _encoding, done) { logs += chunk.toString(); done(); } });
  const logger = createLogger({ ...env, LOG_LEVEL: 'info' }, destination);
  const request = await fixture(t, { logger });
  const response = await request('/failure?secret=PRIVATE_QUERY', { headers: { authorization: 'Bearer PRIVATE_AUTH', cookie: 'token=PRIVATE_COOKIE' } });
  assert.equal(response.status, 500);
  const text = await response.text();
  assert.equal(JSON.parse(text).error.code, 'INTERNAL_SERVER_ERROR');
  assert.doesNotMatch(text, /PRIVATE_TOKEN/);
  await request('/fixture', post('{"value":"PRIVATE_BODY"}'));
  assert.match(logs, /Request failed/);
  assert.doesNotMatch(logs, /PRIVATE_(TOKEN|QUERY|AUTH|COOKIE|BODY)/);
});
