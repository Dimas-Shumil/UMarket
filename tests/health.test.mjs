import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../app.js';

const env = { NODE_ENV: 'test', APP_URL: 'http://localhost:3000', PORT: 3000, TRUST_PROXY: 0, LOG_LEVEL: 'silent' };
async function serve(t, options = {}) {
  const server = createApp({ env, probe: async () => 1, ...options }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  return (path, init) => fetch(url + path, init);
}

test('HTTP liveness and readiness, without opening a real DB connection', async (t) => {
  const request = await serve(t);
  const live = await request('/api/live');
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { ok: true, service: 'jewelry-market' });
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), { ok: true, service: 'jewelry-market', database: 'ok' });
});

test('readiness returns 503 and does not expose database error', async (t) => {
  const request = await serve(t, { probe: async () => { throw new Error('PRIVATE_PASSWORD'); } });
  const response = await request('/api/health');
  assert.equal(response.status, 503);
  assert.equal((await response.json()).database, 'unavailable');
  assert.equal((await request('/api/live')).status, 200);
});

test('stalled probe is bounded and shared among concurrent callers', async (t) => {
  let calls = 0, release;
  const stalled = new Promise((resolve) => { release = resolve; });
  const request = await serve(t, { probe: () => { calls++; return stalled; }, healthTimeoutMs: 40 });
  try {
    const responses = await Promise.all([request('/api/health'), request('/api/health')]);
    assert.deepEqual(responses.map((r) => r.status), [503, 503]);
    assert.equal(calls, 1);
  } finally { release(); }
  assert.equal((await request('/api/health')).status, 200);
});

test('storefront HTML and its public assets are served', async (t) => {
  const request = await serve(t);
  for (const [path, type, content] of [
    ['/', /text\/html/, /Символы<br>утончённости/],
    ['/site/css/main.min.css', /text\/css/, /body/],
    ['/site/js/main.js', /javascript/, /initHero/],
    ['/site/js/hero.js', /javascript/, /initShowcase/],
    ['/site/icons/home.svg', /image\/svg\+xml/, /<symbol/],
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), type);
    assert.match(await response.text(), content);
  }
  for (const [path, type] of [
    ['/site/images/hero/new-960.webp', 'image/webp'],
    ['/site/fonts/manrope-cyrillic.woff2', 'font/woff2'],
  ]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), type);
    assert.ok((await response.arrayBuffer()).byteLength > 1000);
  }
});

test('favicon is a public local icon, not a missing resource', async (t) => {
  const request = await serve(t);
  const response = await request('/favicon.ico');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^image\/x-icon(?:;|$)/);
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.readUInt16LE(0),0);
  assert.equal(bytes.readUInt16LE(2),1);
  assert.equal(bytes.readUInt16LE(4),4);
  assert.equal((await request('/favicon.ico',{method:'HEAD'})).status,200);
});

test('unknown paths, placeholders and internal files are not served', async (t) => {
  const request = await serve(t);
  for (const path of ['/missing', '/api/missing', '/.env', '/package.json', '/prisma/schema.prisma', '/admin-pages/login.html', '/catalog.html', '/uploads/products/foo.webp', '/site/scss/main.scss']) {
    const response = await request(path);
    assert.equal(response.status, 404, path);
    assert.equal((await response.json()).error.code, 'NOT_FOUND');
  }
});

test('security headers, request ID and no permissive CORS', async (t) => {
  const request = await serve(t);
  const response = await request('/', { headers: { origin: 'https://other.invalid', 'x-request-id': 'untrusted' } });
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.match(response.headers.get('permissions-policy'), /camera=\(\)/);
  assert.equal(response.headers.get('strict-transport-security'), null);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(response.headers.get('x-request-id'), /^[a-f0-9-]{36}$/);
});

test('production adds HSTS and upgrades insecure requests', async (t) => {
  const request = await serve(t, { env: { ...env, NODE_ENV: 'production', APP_URL: 'https://shop.example' } });
  const response = await request('/api/live');
  assert.match(response.headers.get('strict-transport-security'), /max-age=31536000/);
  assert.match(response.headers.get('content-security-policy'), /upgrade-insecure-requests/);
});

test('API rate limiter rejects excess requests', async (t) => {
  const request = await serve(t, { rateLimitOptions: { limit: 2, windowMs: 60_000 } });
  assert.equal((await request('/api/live')).status, 200);
  assert.equal((await request('/api/live')).status, 200);
  const response = await request('/api/live');
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error.code, 'RATE_LIMITED');
});
