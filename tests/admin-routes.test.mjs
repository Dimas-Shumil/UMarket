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

test('admin navigation keeps the same ordered links across accessible pages', async t => {
  const env = { NODE_ENV: 'test', APP_URL: 'http://localhost:3000', PORT: 3000, TRUST_PROXY: 0, LOG_LEVEL: 'silent' };
  const roles = ['OWNER', 'MANAGER', 'STAFF'];
  const crypt = security('01'.repeat(32));
  const tokens = roles.map((_, index) => String(index).repeat(43));
  const rolesByDigest = new Map(tokens.map((token, index) => [crypt.digest('session', token), roles[index]]));
  const db = {
    session: { findFirst: async ({ where }) => ({
      userId: rolesByDigest.get(where.tokenDigest), scope: 'ADMIN', user: { status: 'ACTIVE' }, lastSeenAt: new Date(),
    }) },
    employee: { findFirst: async ({ where }) => ({ id: where.userId, role: where.userId }) },
  };
  const server = createApp({ env, probe: async () => 1, admin: adminRoutes(db, crypt, env) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const call = (path, token) => fetch('http://127.0.0.1:' + server.address().port + path, {
    headers: { cookie: 'um_admin_session=' + token },
  });

  const ownerPaths = ['/admin/employees', '/admin/categories', '/admin/collections', '/admin/products'];
  for (const [index, role] of roles.entries()) {
    const expected = ['/admin', '/admin/branches', ...(role === 'OWNER' ? ownerPaths : []), '/admin/inventory', '/admin/orders', '/admin/fittings', '/admin/consultations', '/admin/reservations', '/admin/transfers', '/admin/sales', ...(role !== 'STAFF' ? ['/admin/finances'] : []), ...(role === 'OWNER' ? ['/admin/settings'] : [])];
    const pages = expected.map(path => [path, path]);
    pages.push(['/admin/orders/00000000-0000-4000-8000-000000000001','/admin/orders']);
    if (role === 'OWNER') {
      pages.push(['/admin/products/new', '/admin/products'],
        ['/admin/products/00000000-0000-4000-8000-000000000001/edit', '/admin/products']);
    }
    for (const [path, current] of pages) {
      const response = await call(path + '?test=1', tokens[index]);
      assert.equal(response.status, 200, role + ' ' + path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const html = await response.text();
      const nav = html.match(/<nav class="sidebar"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
      assert.ok(nav, path);
      assert.deepEqual(Array.from(nav.matchAll(/href="([^"]+)"/g), match => match[1]), expected, path);
      assert.deepEqual(Array.from(nav.matchAll(/href="([^"]+)" aria-current="page"/g), match => match[1]), [current], path);
      assert.match(nav, /<button[^>]+>Выйти<\/button>/);
    }
    if (role === 'STAFF') {
      assert.equal((await call('/admin/finances',tokens[index])).status,403);
      assert.equal((await call('/api/admin/finances',tokens[index])).status,403);
    }
    if (role !== 'OWNER') {
      for (const path of [...ownerPaths, '/admin/settings']) assert.equal((await call(path, tokens[index])).status, 403, role + ' ' + path);
    }
  }
});

test('verified admin reads have an employee budget independent of public requests', async t => {
  const env = { NODE_ENV: 'test', APP_URL: 'http://localhost:3000', PORT: 3000, TRUST_PROXY: 0, LOG_LEVEL: 'silent' };
  const crypt = security('01'.repeat(32));
  const ownerToken = 'a'.repeat(43);
  const staffToken = 'b'.repeat(43);
  const unknownToken = 'c'.repeat(43);
  const sessions = new Map([
    [crypt.digest('session', ownerToken), 'owner'],
    [crypt.digest('session', staffToken), 'staff'],
  ]);
  let sessionReads = 0, employeeReads = 0;
  const db = {
    session: { findFirst: async ({ where }) => {
      sessionReads++;
      const userId = sessions.get(where.tokenDigest);
      return userId ? { userId, scope: 'ADMIN', user: { status: 'ACTIVE' }, lastSeenAt: new Date() } : null;
    } },
    employee: { findFirst: async ({ where }) => {
      employeeReads++;
      return { id: where.userId, role: where.userId === 'owner' ? 'OWNER' : 'STAFF',
        user: { email: where.userId + '@example.test' } };
    } },
  };
  const server = createApp({ env, probe: async () => 1, rateLimitOptions: { limit: 2 },
    admin: adminRoutes(db, crypt, env) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (path, token, method = 'GET') => fetch(base + path, {
    method, headers: { origin: env.APP_URL, ...(token && { cookie: 'um_admin_session=' + token }) },
  });

  // Anonymous reads still consume the shared IP budget.
  assert.equal((await call('/api/live')).status, 200);
  assert.equal((await call('/api/admin/me', unknownToken)).status, 401);
  assert.equal((await call('/api/live')).status, 429);
  assert.equal((await call('/api/admin/auth/login', ownerToken, 'POST')).status, 429);
  assert.equal((await call('/api/admin/auth/logout', ownerToken, 'POST')).status, 429);

  // The navigation context and employee page use the same verified budget.
  const context = await call('/api/admin/auth/context', ownerToken);
  assert.equal(context.status, 200);
  assert.equal((await context.json()).authenticated, true);
  for (let index = 0; index < 599; index++) {
    const response = await call('/api/admin/me', ownerToken);
    assert.equal(response.status, 200);
    await response.json();
  }
  assert.equal(sessionReads, 601);
  assert.equal(employeeReads, 600);
  const limited = await call('/api/admin/me', ownerToken);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, 'RATE_LIMITED');
  assert.equal((await call('/api/admin/me', staffToken)).status, 200);
});
