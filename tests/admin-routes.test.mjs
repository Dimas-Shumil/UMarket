import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../app.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { security } from '../config/auth.js';
import { isLocalOwnerDatabase } from '../services/owner.service.js';

test('06.1: owner bootstrap permits only local development database', () => {
  const DATABASE_URL = 'postgresql://dev:example@127.0.0.1:5432/jewelry_market?schema=public';
  assert.equal(isLocalOwnerDatabase({ NODE_ENV: 'development', DATABASE_URL }), true);
  for (const url of [DATABASE_URL.replace('127.0.0.1', 'db.example'), DATABASE_URL.replace('jewelry_market?', 'jewelry_market_test?'), DATABASE_URL + '&host=remote', DATABASE_URL.replace('schema=public', 'schema=other')]) {
    assert.equal(isLocalOwnerDatabase({ NODE_ENV: 'development', DATABASE_URL: url }), false);
  }
  for (const NODE_ENV of ['test', 'production']) assert.equal(isLocalOwnerDatabase({ NODE_ENV, DATABASE_URL }), false);
});
for (const NODE_ENV of ['development', 'production']) test('06.1: HTML guard, private routes and cookie flags in ' + NODE_ENV, async t => {
  const env = { NODE_ENV, APP_URL: NODE_ENV === 'production' ? 'https://example.test' : 'http://localhost:3000', PORT: 3000, TRUST_PROXY: 0, LOG_LEVEL: 'silent' };
  const db = { session: { findFirst: async () => null, create: async ({ data }) => ({ ...data, id: 'guest' }) } };
  const server = createApp({ env, probe: async () => 1, admin: adminRoutes(db, security('01'.repeat(32)), env) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const call = (path, options) => fetch('http://127.0.0.1:' + server.address().port + path, { redirect: 'manual', ...options });
  const page = await call('/admin'); assert.equal(page.status, 302); assert.equal(page.headers.get('location'), '/admin/login'); assert.equal(page.headers.get('cache-control'), 'no-store');
  const login = await call('/admin/login'); assert.equal(login.status, 200); assert.equal(login.headers.get('cache-control'), 'no-store');
  assert.match(await login.text(), /data-admin-login/);
  for (const path of ['/admin-pages/login.html', '/admin-pages/dashboard.html', '/admin/users']) assert.equal((await call(path)).status, 404);
  for (const path of ['/site/js/admin.js', '/site/css/admin.min.css']) assert.equal((await call(path)).status, 200);
  const context = await call('/api/admin/auth/context'); assert.equal(context.status, 200);
  const header = context.headers.getSetCookie()[0];
  assert.match(header, /HttpOnly/i); assert.match(header, /SameSite=Lax/i); assert.match(header, /Path=\//i);
  assert.equal(header.startsWith(NODE_ENV === 'production' ? '__Host-um_admin_session=' : 'um_admin_session='), true);
  assert.equal(/; Secure(?:;|$)/i.test(header), NODE_ENV === 'production');
  assert.equal((await context.json()).authenticated, false);
  assert.equal((await call('/api/admin/me')).status, 401);
  assert.equal((await call('/api/admin/auth/logout', { method: 'POST', headers: { origin: env.APP_URL } })).status, 403);
});
