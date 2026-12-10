import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDatabaseConfig } from '../config/database.js';
import { PrismaClient } from '../generated/prisma/client.ts';
import { loadEnv } from '../config/env.js';
import { security, hashPassword, verifyPassword } from '../config/auth.js';
import { createApp } from '../app.js';
import { authRouter } from '../routes/auth.routes.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { createFirstOwner } from '../services/owner.service.js';
import { createCatalog } from '../services/catalog.service.js';
import { canAccessBranch } from '../services/account-session.service.js';

test('06.1: staff login, scope isolation, live RBAC and owner bootstrap', async t => {
  assert.equal(process.env.NODE_ENV, 'test');
  const env = loadEnv(), schema = 'staff_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Client({ connectionString: env.DATABASE_URL });
  await admin.connect();
  await admin.query('CREATE SCHEMA ' + schema);
  await admin.query('SET search_path TO ' + schema);
  const db = new PrismaClient({ adapter: new PrismaPg(createDatabaseConfig(env, schema), { schema }) });
  t.after(async () => { await db.$disconnect(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); });
  const dir = new URL('../prisma/migrations/', import.meta.url), oldId = randomUUID();
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    if (entry.name === '20261208060100_session_scope') {
      await admin.query(`INSERT INTO "Session" (id,"tokenDigest","idleExpiresAt","expiresAt") VALUES ($1,$2,now()+interval '1 hour',now()+interval '2 hours')`, [oldId, randomUUID()]);
    }
    await admin.query(await readFile(new URL(entry.name + '/migration.sql', dir), 'utf8'));
  }
  assert.equal((await db.session.findUnique({ where: { id: oldId } })).scope, 'BUYER');
  const crypt = security('ef'.repeat(32)), password = 'Тестовый пароль 061', passwordHash = await hashPassword(password);
  const createUser = (email, extra = {}) => db.user.create({ data: { email, emailKey: email, passwordHash, status: 'ACTIVE', ...extra } });
  const buyer = await createUser('buyer@example.test', { profile: { create: {} } });
  assert.equal(await createFirstOwner(db, { email: buyer.email, password }), 'EMAIL_EXISTS');
  assert.equal(await db.employee.count(), 0);
  const result = await Promise.all(['owner-a@example.test', 'owner-b@example.test'].map(email => createFirstOwner(db, { email, password })));
  assert.deepEqual(result.sort(), ['CREATED', 'EXISTS']);
  const owner = await db.employee.findFirstOrThrow({ where: { role: 'OWNER' }, include: { user: true } });
  assert.equal(await verifyPassword(password, owner.user.passwordHash), true);
  assert.equal(await createFirstOwner(db, { email: owner.user.email, password: password + '!' }), 'EXISTS');
  assert.equal((await db.user.findUnique({ where: { id: owner.userId } })).passwordHash, owner.user.passwordHash);
  const branches = await db.branch.findMany({ orderBy: { code: 'asc' } });
  const [a,b,inactive] = branches;
  await db.branch.update({ where: { id: inactive.id }, data: { active: false } });
  const manager = await createUser('manager@example.test', { profile: { create: {} }, employee: { create: { role: 'MANAGER', assignments: { create: [{ branchId: a.id }, { branchId: inactive.id }] } } } });
  const staff = await createUser('staff@example.test', { employee: { create: { role: 'STAFF', assignments: { create: { branchId: b.id } } } } });
  const empty = await createUser('empty@example.test', { employee: { create: { role: 'STAFF' } } });
  const disabled = await createUser('disabled@example.test', { employee: { create: { role: 'STAFF', active: false } } });
  const server = createApp({ env: { ...env, LOG_LEVEL: 'silent' }, probe: async () => 1, rateLimitOptions: { limit: 500 },
    apiRouter: authRouter(db, crypt, env), admin: adminRoutes(db, crypt, env), catalog: createCatalog(db) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (path, who = {}, method = 'GET', body, origin = env.APP_URL) => fetch(base + path, { method, redirect: 'manual',
    headers: { cookie: who.cookie || '', origin, 'X-CSRF-Token': who.csrf || '', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const api = (path, who, method, body, origin) => call('/api/admin' + path, who, method, body, origin);
  const shop = (path, who, method, body) => call('/api' + path, who, method, body);
  const cookie = response => response.headers.getSetCookie()[0]?.split(';')[0];
  async function context(prefix, prior) {
    const res = await call(prefix + '/auth/context', { cookie: prior });
    assert.equal(res.status, 200); assert.equal(res.headers.get('cache-control'), 'no-store');
    return { ...await res.json(), cookie: cookie(res) || prior };
  }
  const adminContext = prior => context('/api/admin', prior);
  const buyerContext = prior => context('/api', prior);
  async function login(prefix, guest, email, pass = password) {
    const response = await call(prefix + '/auth/login', guest, 'POST', { email, password: pass });
    assert.equal(response.status, 204, email);
    assert.match(response.headers.getSetCookie()[0], /HttpOnly/i);
    assert.notEqual(cookie(response), guest.cookie);
    return context(prefix, cookie(response));
  }
  const adminLogin = async email => login('/api/admin', await adminContext(), email);
  const buyerLogin = async email => login('/api', await buyerContext(), email);
  const list = async who => {
    const response = await api('/branches', who); assert.equal(response.status, 200);
    return (await response.json()).branches.map(x => x.id).sort();
  };
  const sessionRow = who => db.session.findUniqueOrThrow({ where: { tokenDigest: crypt.digest('session', who.cookie.split('=')[1]) } });
  const guestPage = await call('/admin');
  assert.equal(guestPage.status, 302); assert.equal(guestPage.headers.get('location'), '/admin/login');
  assert.equal((await call('/admin/login')).status, 200);
  assert.equal((await call('/admin-pages/dashboard.html')).status, 404);
  assert.equal((await api('/me')).status, 401);
  const buyerSession = await buyerLogin(buyer.email);
  assert.equal((await call('/admin', buyerSession)).status, 302);
  const copiedBuyer = { ...buyerSession, cookie: buyerSession.cookie.replace('um_session=', 'um_admin_session=') };
  assert.equal((await api('/me', copiedBuyer)).status, 401);
  assert.equal((await api('/auth/login', copiedBuyer, 'POST', { email: owner.user.email, password })).status, 403);
  const guest = await adminContext();
  assert.equal((await api('/auth/login', { ...guest, csrf: buyerSession.csrf }, 'POST', { email: owner.user.email, password })).status, 403);
  assert.equal((await api('/auth/login', guest, 'POST', { email: owner.user.email, password }, 'https://other.invalid')).status, 403);
  for (const email of [buyer.email, disabled.email, 'missing@example.test']) {
    assert.equal((await api('/auth/login', guest, 'POST', { email, password })).status, 401);
  }
  assert.equal((await api('/auth/login', guest, 'POST', { email: owner.user.email, password: 'wrong' })).status, 401);
  assert.equal((await api('/auth/login', guest, 'POST', { email: owner.user.email, password, role: 'OWNER' })).status, 400);
  const ownerSession = await login('/api/admin', guest, owner.user.email);
  assert.equal((await sessionRow(guest)).revokedAt instanceof Date, true);
  assert.equal(ownerSession.authenticated, true); assert.notEqual(guest.csrf, ownerSession.csrf);
  assert.equal((await api('/me', guest)).status, 401);
  const panel = await call('/admin', ownerSession);
  assert.equal(panel.status, 200); assert.equal(panel.headers.get('cache-control'), 'no-store'); assert.match(await panel.text(), /data-admin-page="dashboard"/);
  assert.equal((await call('/admin/login', ownerSession)).headers.get('location'), '/admin');
  assert.deepEqual(await (await api('/me', ownerSession)).json(), { email: owner.user.email, role: 'OWNER' });
  assert.deepEqual(await list(ownerSession), branches.filter(x => x.id !== inactive.id).map(x => x.id).sort());
  assert.equal(await canAccessBranch(db, owner.userId, b.id, ['OWNER']), true);
  assert.equal((await api('/branches/' + b.id, ownerSession)).status, 200);
  assert.equal((await api('/branches/' + inactive.id, ownerSession)).status, 200);
  assert.equal((await shop('/auth/login', await buyerContext(), 'POST', { email: owner.user.email, password })).status, 401);
  const managerBuyer = await buyerLogin(manager.email);
  await db.product.create({ data: { slug: 'test-061-ring', name: 'Тестовое кольцо', status: 'PUBLISHED',
    category: { connect: { slug: 'rings' } }, items: { create: {
      sku: 'TEST-061-RING', condition: 'NEW', status: 'AT_BRANCH', priceKopecks: 10000n, branchId: a.id,
    } } } });
  assert.equal((await shop('/shopping/cart', managerBuyer, 'PUT', { sku: 'TEST-061-RING' })).status, 204);
  assert.equal((await shop('/shopping/favorites', managerBuyer, 'PUT', { slug: 'test-061-ring' })).status, 204);
  const m = await adminLogin(manager.email), s = await adminLogin(staff.email), e = await adminLogin(empty.email);
  const both = { cookie: managerBuyer.cookie + '; ' + m.cookie, csrf: managerBuyer.csrf };
  assert.deepEqual((await (await shop('/shopping', both)).json()).counts, { cart: 1, favorites: 1 });
  const extraBuyer = await buyerLogin(manager.email);
  assert.equal((await shop('/auth/logout', extraBuyer, 'POST')).status, 204);
  assert.equal((await api('/me', m)).status, 200);
  assert.deepEqual(await list(m), [a.id]); assert.deepEqual(await list(s), [b.id]); assert.deepEqual(await list(e), []);
  assert.deepEqual(await (await api('/me', m)).json(), { email: manager.email, role: 'MANAGER' });
  assert.deepEqual(await (await api('/me', s)).json(), { email: staff.email, role: 'STAFF' });
  const detail = await api('/branches/' + a.id, m);
  const scoped = await detail.json();
  for (const key of ['id','code','name','city','address']) assert.equal(scoped[key], a[key]);
  for (const key of ['employees','stock','version']) assert.ok(!(key in scoped));
  for (const id of [b.id, inactive.id, randomUUID(), 'not-a-uuid']) assert.equal((await api('/branches/' + id, m)).status, 404);
  assert.equal((await api('/branches/' + a.id, s)).status, 404);
  const copiedAdmin = { ...m, cookie: m.cookie.replace('um_admin_session=', 'um_session=') };
  assert.equal((await shop('/auth/sessions', copiedAdmin)).status, 401);
  assert.equal((await shop('/shopping/cart', copiedAdmin, 'PUT', { sku: 'fake' })).status, 403);
  assert.equal((await shop('/account/profile', copiedAdmin)).status, 401);
  const buyerSessions = await (await shop('/auth/sessions', managerBuyer)).json();
  assert.equal(buyerSessions.length, 1);
  assert.equal((await shop('/auth/sessions/' + (await sessionRow(m)).id, managerBuyer, 'DELETE')).status, 404);
  const employee = await db.employee.findUniqueOrThrow({ where: { userId: manager.id } });
  await db.employee.update({ where: { id: employee.id }, data: { role: 'OWNER' } });
  assert.equal((await (await api('/me', m)).json()).role, 'OWNER');
  assert.equal((await api('/branches/' + b.id, m)).status, 200);
  await db.employee.update({ where: { id: employee.id }, data: { role: 'STAFF' } });
  assert.equal((await api('/branches/' + b.id, m)).status, 404);
  await db.employeeBranch.deleteMany({ where: { employeeId: employee.id } });
  assert.deepEqual(await list(m), []); assert.equal((await api('/branches/' + a.id, m)).status, 404);
  await db.employee.update({ where: { id: employee.id }, data: { active: false } });
  assert.equal((await api('/me', m)).status, 401);
  assert.ok((await sessionRow(m)).revokedAt);
  await db.employee.update({ where: { id: employee.id }, data: { active: true } });
  assert.equal((await api('/me', m)).status, 401);
  assert.equal((await shop('/account/profile', managerBuyer)).status, 200);
  await db.user.update({ where: { id: staff.id }, data: { status: 'DISABLED' } });
  assert.equal((await api('/me', s)).status, 401); assert.ok((await sessionRow(s)).revokedAt);
  const staffEmployee = await db.employee.findUniqueOrThrow({ where: { userId: empty.id } });
  await db.employee.delete({ where: { id: staffEmployee.id } });
  assert.equal((await api('/me', e)).status, 401);
  const live = await adminLogin(manager.email);
  const row = await sessionRow(live);
  assert.equal(+row.expiresAt - +row.createdAt, 8 * 3600_000);
  assert.equal(+row.idleExpiresAt - +row.createdAt, 30 * 60_000);
  const previousSeen = new Date(Date.now() - 120_000);
  await db.session.update({ where: { id: row.id }, data: { lastSeenAt: previousSeen } });
  assert.equal((await api('/me', live)).status, 200);
  const refreshed = await sessionRow(live);
  assert.ok(+refreshed.lastSeenAt > +previousSeen);
  assert.equal(+refreshed.idleExpiresAt - +refreshed.lastSeenAt, 30 * 60_000);
  // Valid administrative logout cannot be triggered with a buyer CSRF token.
  assert.equal((await api('/auth/logout', { ...live, csrf: managerBuyer.csrf }, 'POST')).status, 403);
  assert.equal((await api('/auth/logout', live, 'POST')).status, 204);
  assert.equal((await api('/me', live)).status, 401);
  assert.equal((await shop('/auth/sessions', managerBuyer)).status, 200);
  assert.deepEqual((await (await shop('/shopping', managerBuyer)).json()).counts, { cart: 1, favorites: 1 });
  const logoutAfterDisable = await adminLogin(manager.email);
  await db.employee.update({ where: { id: employee.id }, data: { active: false } });
  assert.equal((await api('/auth/logout', logoutAfterDisable, 'POST')).status, 204);
  await db.employee.update({ where: { id: employee.id }, data: { active: true } });
  assert.equal((await api('/me', logoutAfterDisable)).status, 401);
  const expired = await adminLogin(manager.email);
  const old = new Date(Date.now() - 3600_000);
  await db.session.update({ where: { id: (await sessionRow(expired)).id }, data: { createdAt: old, lastSeenAt: old, idleExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await api('/me', expired)).status, 401);
  const absolute = await adminLogin(manager.email);
  await db.session.update({ where: { id: (await sessionRow(absolute)).id }, data: { createdAt: old, lastSeenAt: old, idleExpiresAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await api('/me', absolute)).status, 401);
  const resetAdmin = await adminLogin(manager.email);
  assert.equal((await shop('/auth/forgot-password', managerBuyer, 'POST', { email: manager.email })).status, 202);
  const challenge = await db.authChallenge.findFirstOrThrow({ where: { userId: manager.id, purpose: 'RESET_PASSWORD' } });
  const mail = await db.outboxMessage.findFirstOrThrow({ where: { operationId: challenge.id } });
  assert.equal((await shop('/auth/reset-password', managerBuyer, 'POST', { id: challenge.id, secret: crypt.open(mail.payload).secret, password: password + ' new' })).status, 204);
  assert.equal((await api('/me', resetAdmin)).status, 401);
  assert.equal((await shop('/auth/sessions', managerBuyer)).status, 401);
  assert.equal((await shop('/catalog')).status, 200);
  assert.equal((await shop('/shopping', buyerSession)).status, 200);
  for (let i = 0; i < 13; i++) {
    const response = await api('/auth/login', await adminContext(), 'POST', { email: 'rate@example.test', password: 'wrong' });
    assert.equal(response.status, i === 12 ? 429 : 401);
  }
});
