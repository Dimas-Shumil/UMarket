import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { loadEnv } from '../config/env.js';
import { security } from '../config/auth.js';
import { createApp } from '../app.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { authRouter } from '../routes/auth.routes.js';
import { issueSession } from '../services/account-session.service.js';
import { createCatalog } from '../services/catalog.service.js';
import { reserveInTransaction, cancelInTransaction, expireReservation, expireDueReservations } from '../services/reservation.service.js';

// Run through scripts/test-db.mjs only: isolated schema on the verified _test DB.
test('07.1: populated migration, competing connections, receipts, payment guard and buyer availability', async t => {
  assert.equal(process.env.NODE_ENV, 'test');
  const env = { ...loadEnv(), LOG_LEVEL: 'silent', CATALOG_DEMO: false };
  const schema = 'reservation71_' + randomUUID().replaceAll('-', '');
  const sql = new pg.Client(env.DATABASE_URL);
  let db, server, schemaCreated;
  t.after(async () => {
    try {
      if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await db?.$disconnect();
      if (schemaCreated) { await sql.query('ROLLBACK'); await sql.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    } finally { await sql.end(); }
  });
  await sql.connect();
  await sql.query('CREATE SCHEMA ' + schema);
  schemaCreated = true;
  await sql.query('SET search_path TO ' + schema);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  const dirs = (await readdir(migrations, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort();
  const migration = '20261210070100_reservations';
  assert.ok(dirs.includes(migration));
  for (const name of dirs.filter(n => n < migration)) {
    await sql.query(await readFile(new URL(name + '/migration.sql', migrations), 'utf8'));
  }
  const [{ id: branchId }, { id: otherBranch }] = (await sql.query('SELECT id FROM "Branch" WHERE active ORDER BY code LIMIT 2')).rows;
  const productId = randomUUID(), a = randomUUID(), b = randomUUID(), draft = randomUUID();
  await sql.query(`INSERT INTO "Product" (id,slug,name,status,"categoryId")
    SELECT $1,'reserve-ring','Кольцо','PUBLISHED',id FROM "Category" WHERE slug='rings'`, [productId]);
  for (const [id, sku, status, price] of [[a, 'RES-A', 'AT_BRANCH', 10000], [b, 'RES-B', 'AT_BRANCH', 20000], [draft, 'RES-DRAFT', 'DRAFT', 30000]]) {
    await sql.query(`INSERT INTO "Item" (id,sku,condition,status,"productId","branchId","priceKopecks")
      VALUES ($1,$2,'NEW',$3,$4,$5,$6)`, [id, sku, status, productId, branchId, price]);
  }
  const before = (await sql.query('SELECT * FROM "Item" ORDER BY sku')).rows;
  for (const name of dirs.filter(n => n >= migration)) {
    await sql.query(await readFile(new URL(name + '/migration.sql', migrations), 'utf8'));
  }
  assert.deepEqual((await sql.query('SELECT * FROM "Item" ORDER BY sku')).rows, before);
  const adapter = new PrismaPg({ connectionString: env.DATABASE_URL, options: '-c search_path=' + schema }, { schema });
  db = new PrismaClient({ adapter });
  const crypt = security('cd'.repeat(32));
  async function identity(role, branches = []) {
    const email = randomUUID() + '@reserve.test';
    const user = await db.user.create({ data: { email, emailKey: email, status: 'ACTIVE', passwordHash: 'test',
      employee: { create: { role, assignments: { create: branches.map(branchId => ({ branchId })) } } } }, include: { employee: true } });
    const issued = await issueSession(db, crypt, user.id, 'ADMIN');
    return { actor: user.employee, headers: { cookie: 'um_admin_session=' + issued.token,
      'x-csrf-token': crypt.digest('csrf', issued.session.tokenDigest) } };
  }
  const owner = await identity('OWNER'), manager = await identity('MANAGER', [branchId]),
    other = await identity('MANAGER', [otherBranch]), staff = await identity('STAFF', [branchId]);
  const guest = await issueSession(db, crypt);
  const buyer = { headers: { cookie: 'um_session=' + guest.token, 'x-csrf-token': crypt.digest('csrf', guest.session.tokenDigest) } };
  server = createApp({ env, probe: async () => 1, rateLimitOptions: { limit: 500 }, admin: adminRoutes(db, crypt, env),
    apiRouter: authRouter(db, crypt, env), catalog: createCatalog(db) }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  const call = (path, method = 'GET', body, who = owner) => fetch(host + path, { method, headers: {
    ...who.headers, origin: env.APP_URL, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  async function json(response, status = 200) {
    const r = await response, body = await r.text();
    assert.equal(r.status, status, body);
    return body ? JSON.parse(body) : null;
  }
  const input = (itemId, purpose = 'PURCHASE') => ({ itemId, purpose, operationId: randomUUID() });
  const cancellation = reservationId => ({ reservationId, operationId: randomUUID() });
  const api = '/api/admin/reservations';
  const hold = (body, who = manager) => call(api, 'POST', body, who);
  const cancel = (body, who = manager) => call(api + '/' + body.reservationId + '/cancel', 'POST', { operationId: body.operationId }, who);
  const cart = () => json(call('/api/shopping', 'GET', undefined, buyer));
  const catalog = sku => call('/api/catalog/reserve-ring?item=' + sku);
  const transaction = fn => db.$transaction(fn, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 });
  const reserve = body => transaction(tx => reserveInTransaction(tx, manager.actor, body));
  const release = body => transaction(tx => cancelInTransaction(tx, manager.actor, body));
  const active = itemId => db.reservation.count({ where: { itemId, status: 'ACTIVE' } });
  const overdue = async id => { await db.reservation.update({ where: { id }, data: {
    createdAt: new Date(Date.now() - 172800000), expiresAt: new Date(Date.now() - 60000) } }); };

  // API boundary: buyers cannot reserve directly; staff permission remains conservative.
  assert.equal((await hold(input(a), other)).status, 404);
  assert.equal((await hold(input(a), staff)).status, 403);
  assert.equal((await hold(input(a), buyer)).status, 401);
  assert.equal((await hold(input(a), { headers: { cookie: manager.headers.cookie } })).status, 403);
  assert.equal((await hold({ ...input(a), expiresAt: new Date().toISOString() })).status, 400);
  await json(hold(input(draft)), 409);
  // Cart is not a reservation. Save both items before the competing holds.
  for (const sku of ['RES-A', 'RES-B']) await json(call('/api/shopping/cart', 'PUT', { sku }, buyer), 204);
  assert.equal(await db.reservation.count(), 0);
  assert.equal((await cart()).total, '30000');
  assert.equal((await json(catalog('RES-A'))).product.sku, 'RES-A');

  // No global staff advisory lock here: separate interactive transactions compete on Item itself.
  const purchase = input(a), fitting = input(a, 'FITTING');
  const outcomes = await Promise.all([reserve(purchase), reserve(fitting)]);
  assert.deepEqual(outcomes.map(x => x.status).sort(), [201, 409]);
  const winner = outcomes.findIndex(x => x.status === 201);
  const won = outcomes[winner], lost = outcomes[1 - winner];
  const wonInput = [purchase, fitting][winner], lostInput = [purchase, fitting][1 - winner];
  const first = won.result;
  assert.equal(+new Date(first.expiresAt) - +new Date(first.createdAt), first.purpose === 'PURCHASE' ? 7200000 : 86400000);
  assert.equal(await active(a), 1);
  assert.deepEqual(await reserve(wonInput), won);
  assert.deepEqual(await reserve(lostInput), lost);
  assert.equal((await reserve({ ...wonInput, purpose: wonInput.purpose === 'FITTING' ? 'PURCHASE' : 'FITTING' })).status, 409);
  assert.equal((await reserve({ ...wonInput, itemId: b })).status, 409);
  assert.deepEqual(await json(hold(wonInput), 201), first);

  // The SQL index is a second line of defense, independent of the service.
  await assert.rejects(sql.query(`INSERT INTO "Reservation" (id,"itemId","branchId","createdById",purpose,"expiresAt")
    VALUES ($1,$2,$3,$4,'FITTING',now()+interval '1 hour')`, [randomUUID(), a, branchId, manager.actor.id]), { code: '23505' });
  await assert.rejects(sql.query(`UPDATE "Item" SET status='SOLD' WHERE id=$1`, [a]), { code: '23514' });
  assert.equal((await json(call('/api/admin/items/' + a))).reserved, true);
  assert.equal((await json(call('/api/admin/items/' + a))).commands.length, 0);
  assert.equal((await catalog('RES-A')).status, 404);
  assert.equal((await json(call('/api/catalog/reserve-ring'))).product.sku, 'RES-B');
  assert.equal((await json(call('/api/catalog'))).products.find(p => p.slug === 'reserve-ring').sku, 'RES-B');
  const blocked = await cart();
  assert.equal(blocked.total, '20000');
  assert.equal(blocked.cart.find(r => r.key === 'RES-A').reason, 'Экземпляр зарезервирован');
  assert.equal(blocked.cart.find(r => r.key === 'RES-A').product, null);
  assert.equal((await call('/api/shopping/cart', 'PUT', { sku: 'RES-A' }, buyer)).status, 409);
  assert.equal((await call('/checkout', 'GET', undefined, buyer)).status, 200);

  const independentInput = input(b, 'PICKUP');
  const retries = await Promise.all([reserve(independentInput), reserve(independentInput)]);
  assert.equal(retries[0].status, 201);
  assert.deepEqual(retries[0], retries[1]);
  const second = retries[0].result;
  assert.equal(+new Date(second.expiresAt) - +new Date(second.createdAt), 172800000);
  assert.equal(await active(b), 1);
  assert.equal((await cart()).total, '0');
  assert.equal((await call('/api/catalog/reserve-ring')).status, 404);

  const cancelFirst = cancellation(first.id);
  assert.equal((await cancel(cancelFirst, other)).status, 404);
  const cancelled = await json(cancel(cancelFirst));
  assert.equal(cancelled.status, 'CANCELLED');
  assert.deepEqual(await json(cancel(cancelFirst)), cancelled);
  assert.equal((await cancel({ ...cancelFirst, reservationId: second.id })).status, 409);
  assert.equal(await active(a), 0);
  assert.equal((await cart()).total, '10000');
  // Both the successful and rejected create receipts remain stable after cancellation.
  assert.deepEqual(await reserve(wonInput), won);
  assert.deepEqual(await reserve(lostInput), lost);
  const newer = (await reserve(input(a))).result;
  assert.ok(newer && newer.id !== first.id);
  assert.equal((await release(cancellation(first.id))).result.status, 'CANCELLED');
  assert.equal((await expireReservation(db, first.id)).result.status, 'CANCELLED');
  assert.equal(await active(a), 1);

  // Unknown/pending/successful payment states block expiration AND manual release.
  await overdue(second.id);
  for (const paymentState of ['UNKNOWN', 'PENDING', 'SUCCEEDED']) {
    await db.reservation.update({ where: { id: second.id }, data: { paymentState } });
    assert.equal((await expireReservation(db, second.id)).status, 409);
    assert.equal((await release(cancellation(second.id))).status, 409);
    await expireDueReservations(db);
    assert.equal(await active(b), 1);
  }
  // Test fixture simulates authoritative reconciliation, not a public state setter.
  await db.reservation.update({ where: { id: second.id }, data: { paymentState: 'CONFIRMED_UNPAID' } });
  await expireDueReservations(db);
  assert.equal((await expireReservation(db, second.id)).result.status, 'EXPIRED');
  assert.equal(await active(b), 0);
  assert.equal((await cart()).total, '20000');
  assert.equal((await json(catalog('RES-B'))).product.sku, 'RES-B');

  // An early expiry does not release; race of expiry and a new create has one active hold at most.
  assert.equal((await expireReservation(db, newer.id)).result.status, 'ACTIVE');
  await overdue(newer.id);
  const raceInput = input(a, 'FITTING');
  const [expired, raced] = await Promise.all([expireReservation(db, newer.id), reserve(raceInput)]);
  assert.equal(expired.result.status, 'EXPIRED');
  assert.ok([201, 409].includes(raced.status));
  const next = raced.status === 201 ? raced : await reserve(input(a, 'FITTING'));
  assert.equal(next.status, 201);
  assert.equal(await active(a), 1);
  assert.equal((await expireReservation(db, newer.id)).result.status, 'EXPIRED');
  assert.equal((await release(cancellation(newer.id))).result.status, 'EXPIRED');
  assert.equal(await active(a), 1);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: a } })).status, 'AT_BRANCH');
  assert.equal(await db.auditEvent.count({ where: { objectType: 'Item', objectId: a, action: 'RESERVATION_CREATED' } }), 3);
  assert.equal(await db.auditEvent.count({ where: { objectType: 'Item', objectId: a, action: 'RESERVATION_CANCELLED' } }), 1);
  assert.equal(await db.auditEvent.count({ where: { objectType: 'Item', objectId: a, action: 'RESERVATION_EXPIRED' } }), 1);
});
