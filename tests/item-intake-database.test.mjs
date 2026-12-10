import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { PrismaPg } from '@prisma/adapter-pg';
import { createDatabaseConfig } from '../config/database.js';
import { PrismaClient } from '../generated/prisma/client.ts';
import { createApp } from '../app.js';
import { security } from '../config/auth.js';
import { loadEnv } from '../config/env.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { authRouter } from '../routes/auth.routes.js';
import { issueSession } from '../services/account-session.service.js';
import { createCatalog } from '../services/catalog.service.js';

test('06.6: branch-scoped intake, price history, galleries, availability and retirement via HTTP', async t => {
  assert.equal(process.env.NODE_ENV, 'test');
  const root = await mkdtemp(path.join(tmpdir(), 'umarket-media-test-'));
  const env = { ...loadEnv(), UPLOADS_DIR: root, LOG_LEVEL: 'silent' };
  const schema = 'intake66_' + randomUUID().replaceAll('-', '');
  const client = new pg.Client(env.DATABASE_URL);
  let db, server, schemaCreated;
  t.after(async () => {
    try {
      if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await db?.$disconnect();
      if (schemaCreated) await client.query('DROP SCHEMA ' + schema + ' CASCADE');
      await client.end();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  await client.connect();
  await client.query('CREATE SCHEMA ' + schema);
  schemaCreated = true;
  await client.query('SET search_path TO ' + schema);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  const dirs = (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory());
  for (const { name } of dirs.sort((left, right) => left.name.localeCompare(right.name))) {
    await client.query(await readFile(new URL(name + '/migration.sql', migrations), 'utf8'));
  }
  const adapter = new PrismaPg(createDatabaseConfig(env, schema), { schema });
  db = new PrismaClient({ adapter });
  const crypt = security('cd'.repeat(32));
  server = createApp({ env, probe: async () => 1, rateLimitOptions: { limit: 500 },
    admin: adminRoutes(db, crypt, env), apiRouter: authRouter(db, crypt, env), catalog: createCatalog(db)
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  const [first, second] = await db.branch.findMany({ where: { active: true }, orderBy: { name: 'asc' }, take: 2 });
  const category = await db.category.findUniqueOrThrow({ where: { slug: 'rings' } });
  const history = await db.collection.findUniqueOrThrow({ where: { slug: 'history' } });
  async function identity(role, branches = []) {
    const email = role.toLowerCase() + '-' + randomUUID() + '@intake.test';
    const user = await db.user.create({
      data: { email, emailKey: email, status: 'ACTIVE', passwordHash: 'test',
        employee: { create: { role, assignments: { create: branches.map(branch => ({ branchId: branch.id })) } } } },
      include: { employee: true }
    });
    const issued = await issueSession(db, crypt, user.id, 'ADMIN');
    return { id: user.employee.id, cookie: 'um_admin_session=' + issued.token,
      'x-csrf-token': crypt.digest('csrf', issued.session.tokenDigest) };
  }
  const owner = await identity('OWNER');
  const manager = await identity('MANAGER', [first, second]);
  const staff = await identity('STAFF', [second]);
  const outsider = await identity('STAFF', [first]);
  function api(url, method = 'GET', body, actor = owner, origin = env.APP_URL) {
    const { id, ...headers } = actor;
    return fetch(host + url, { method, headers: { ...headers, origin,
      ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  }
  async function json(response, status = 200) {
    const result = await response;
    const body = await result.text();
    assert.equal(result.status, status, body);
    return body ? JSON.parse(body) : null;
  }
  const product = await json(api('/api/admin/products', 'POST', {
    id: randomUUID(), name: 'Кольцо для приёмки', categoryId: category.id, description: null, manufacturer: null, collectionIds: [history.id]
  }), 201);
  await json(api('/api/admin/products/' + product.id + '/publish', 'POST', { version: product.version }));
  const items = '/api/admin/items';
  const base = { productId: product.id, branchId: second.id, sku: '  test-ring  ', uin: '0001234',
    condition: 'USED', weightGrams: '3,250', metal: 'Золото', color: 'Жёлтый', fineness: 585,
    sizeValue: '17.5', sizeUnit: 'мм', defects: 'Царапина на шинке',
    conditionDescription: 'Небольшие следы носки', completeness: 'Коробка',
    stones: [{ kind: 'Изумруд', carats: '0,31', quantity: 1 }] };
  const input = { ...base, id: randomUUID(), operationId: randomUUID() };
  const operation = version => ({ version, operationId: randomUUID() });
  const url = items + '/' + input.id;
  const gallery = url + '/media';
  const draft = await json(api(items, 'POST', input, staff), 201);
  assert.equal(draft.sku, 'TEST-RING');
  assert.equal(draft.uin, '0001234');
  assert.equal(draft.stones[0].carats, '0.31');
  assert.equal(draft.receivedAt, null);
  assert.equal((await json(api(items, 'POST', input, staff), 201)).id, draft.id);
  assert.equal(await db.item.count({ where: { productId: product.id } }), 1);
  assert.equal((await api(items, 'POST', { ...input, sku: 'DIFFERENT' }, staff)).status, 409);
  assert.equal((await api(items, 'POST', { ...input, id: randomUUID(), operationId: randomUUID(), uin: null }, manager)).status, 409);
  assert.equal((await api(items, 'POST', { ...input, id: randomUUID(), operationId: randomUUID(), sku: 'TEST-2' }, manager)).status, 409);
  assert.equal((await api(items, 'POST', { ...input, id: randomUUID(), operationId: randomUUID(), sku: 'OTHER', uin: null }, outsider)).status, 404);
  assert.equal((await api(items, 'POST', input, staff, 'https://outside.invalid')).status, 403);
  assert.equal((await api(items, 'POST', input, { cookie: staff.cookie })).status, 403);
  assert.equal((await api(url, 'GET', undefined, outsider)).status, 404);
  assert.equal((await api(url + '/history', 'GET', undefined, outsider)).status, 404);
  assert.equal((await api(gallery, 'GET', undefined, outsider)).status, 404);
  assert.equal((await json(api(items + '?q=000123&branchId=' + second.id + '&condition=USED&status=DRAFT',
    'GET', undefined, outsider))).total, 0);
  assert.equal((await json(api(items + '?q=000123&branchId=' + second.id + '&condition=USED&status=DRAFT',
    'GET', undefined, staff))).total, 1);

  const price = { ...operation(1), priceKopecks: '1234500', reason: 'Приёмка' };
  assert.equal((await api(url + '/price', 'PATCH', price, staff)).status, 403);
  assert.equal((await json(api(url + '/price', 'PATCH', price, manager))).priceKopecks, '1234500');
  await json(api(url + '/price', 'PATCH', price, manager));
  assert.equal(await db.itemPriceHistory.count({ where: { itemId: draft.id } }), 1);
  assert.equal((await api(url + '/receive', 'POST', operation(2), staff)).status, 409);
  const edits = await Promise.all(['Жёлтое золото', 'Красное золото'].map(metal =>
    api(url, 'PATCH', { ...operation(2), metal }, staff)));
  assert.deepEqual(edits.map(result => result.status).sort(), [200, 409]);
  assert.equal(await db.auditEvent.count({ where: { objectId: draft.id, action: 'ITEM_EDIT' } }), 1);

  async function upload(target, actor, color) {
    const image = await sharp({ create: { width: 48, height: 32, channels: 3, background: color } }).jpeg().toBuffer();
    const form = new FormData();
    form.append('photo', new Blob([image], { type: 'image/jpeg' }), 'intake.jpg');
    return fetch(host + target + '/uploads', { method: 'POST', body: form, headers: {
      cookie: actor.cookie, 'x-csrf-token': actor['x-csrf-token'], 'x-upload-id': randomUUID(), origin: env.APP_URL
    } });
  }
  const modelGallery = '/api/admin/products/' + product.id + '/media';
  const modelPhoto = await json(upload(modelGallery, owner, '#222245'), 201);
  const modelVersion = (await json(api(modelGallery))).version;
  await json(api(modelGallery, 'PUT', { ...operation(modelVersion), media: [{ assetId: modelPhoto.assetId, altText: 'Фото модели' }] }));
  assert.equal((await upload(gallery, outsider, '#999999')).status, 404);
  const photos = [];
  for (const color of ['#ffcc11', '#1122cc', '#cc1133']) photos.push(await json(upload(gallery, staff, color), 201));
  assert.equal((await api(photos[0].url, 'GET', undefined, outsider)).status, 404);
  const galleryInput = photos.map(({ assetId }, index) => ({ assetId, altText: ['Общий вид', 'Деталь', 'Царапина'][index] }));
  assert.equal((await api(gallery, 'PUT', { ...operation(3), media: galleryInput }, manager)).status, 409);
  assert.equal((await api(gallery, 'PUT', { ...operation(3),
    media: [{ assetId: modelPhoto.assetId, altText: 'Чужой файл' }] }, staff)).status, 409);
  await json(api(gallery, 'PUT', { ...operation(3), media: galleryInput.slice(0, 2) }, staff));
  assert.equal((await api(url + '/receive', 'POST', operation(4), staff)).status, 409);
  await json(api(gallery, 'PUT', { ...operation(4), media: galleryInput }, staff));
  const thumb = '/media/' + photos[0].assetId + '/thumb.webp';
  const detailApi = '/api/catalog/' + product.slug + '?item=TEST-RING';
  assert.equal((await api(thumb)).status, 404);
  assert.equal((await api(detailApi)).status, 404);
  const receive = operation(5);
  const accepted = await json(api(url + '/receive', 'POST', receive, staff));
  assert.equal(accepted.status, 'AT_BRANCH');
  assert.equal(accepted.visible, true);
  assert.ok(accepted.receivedAt);
  assert.equal((await json(api(url + '/receive', 'POST', receive, staff))).receivedAt, accepted.receivedAt);
  assert.equal((await db.item.findUniqueOrThrow({ where: { id: draft.id } })).receivedById, staff.id);
  assert.equal(await db.auditEvent.count({ where: { objectId: draft.id, action: 'ITEM_RECEIVE' } }), 1);
  assert.equal((await api(url, 'PATCH', { ...operation(6), color: 'Красный' }, staff)).status, 403);
  assert.equal((await api(url, 'PATCH', { ...operation(6), condition: 'NEW' }, manager)).status, 409);
  assert.equal((await api(gallery, 'PUT', { ...operation(6), media: galleryInput.slice(0, 2) }, manager)).status, 409);
  assert.equal((await api(thumb)).status, 200);
  assert.equal((await json(api(detailApi))).product.cardPhotos[0], thumb);
  assert.equal((await json(api('/api/catalog?category=rings&collection=history'))).products[0].photos.length, 3);

  const buyerSession = await issueSession(db, crypt, null, 'BUYER');
  const buyer = { cookie: 'um_session=' + buyerSession.token,
    'x-csrf-token': crypt.digest('csrf', buyerSession.session.tokenDigest) };
  await json(api('/api/shopping/favorites', 'PUT', { slug: product.slug }, buyer), 204);
  await json(api('/api/shopping/cart', 'PUT', { sku: draft.sku }, buyer), 204);
  const shopping = await json(api('/api/shopping', 'GET', undefined, buyer));
  assert.equal(shopping.cart[0].product.cardPhotos[0], thumb);
  assert.equal(shopping.favorites[0].product.cardPhotos[0], thumb);
  await json(api(url + '/archive', 'POST', { ...operation(6), reason: 'Ошибка учёта' }, manager));
  assert.equal((await api(detailApi)).status, 404);
  assert.equal((await api(thumb)).status, 404);
  assert.equal((await json(api('/api/shopping', 'GET', undefined, buyer))).cart[0].product, null);
  assert.equal((await api(url, 'DELETE', operation(7))).status, 409);
  await json(api(url + '/restore', 'POST', { ...operation(7), reason: 'Уточнены данные' }, manager));
  assert.equal((await json(api(url + '/receive', 'POST', operation(8), staff))).receivedAt, accepted.receivedAt);

  const mistake = { ...base, id: randomUUID(), operationId: randomUUID(), sku: 'MISTAKE', uin: null };
  await json(api(items, 'POST', mistake, staff), 201);
  const mistakeUrl = items + '/' + mistake.id;
  const deleted = operation(1);
  assert.equal((await api(mistakeUrl, 'DELETE', deleted, manager)).status, 403);
  assert.equal((await json(api(mistakeUrl, 'DELETE', deleted))).deleted, true);
  await json(api(mistakeUrl, 'DELETE', deleted));
  assert.equal((await api(items, 'POST', { ...mistake, operationId: randomUUID() }, staff)).status, 409);
  await db.employeeBranch.deleteMany({ where: { employeeId: staff.id } });
  assert.equal((await api(url + '/history', 'GET', undefined, staff)).status, 404);
  assert.equal((await api(photos[0].url, 'GET', undefined, staff)).status, 404);

  const freshInput = { ...base, id: randomUUID(), branchId: first.id, condition: 'NEW', sku: 'NEW-BRANCH',
    uin: null, operationId: randomUUID() };
  const fresh = await json(api(items, 'POST', freshInput, outsider), 201);
  const freshUrl = items + '/' + fresh.id;
  await json(api(freshUrl + '/price', 'PATCH', { ...operation(1), priceKopecks: '560000', reason: 'Приёмка' }, manager));
  const received = await json(api(freshUrl + '/receive', 'POST', operation(2), outsider));
  assert.equal(received.photoCount, 0);
  assert.equal(received.visible, true);
  assert.equal((await json(api('/api/catalog/' + product.slug + '?item=NEW-BRANCH'))).product.cardPhotos[0],
    '/media/' + modelPhoto.assetId + '/thumb.webp');
  const samePrice = { ...operation(3), priceKopecks: '560000', reason: 'Цена сверена' };
  await json(api(freshUrl + '/price', 'PATCH', samePrice, manager));
  assert.equal((await api(freshUrl + '/price', 'PATCH', { ...samePrice, priceKopecks: '260000' }, manager)).status, 409);
  assert.equal(await db.itemPriceHistory.count({ where: { itemId: fresh.id } }), 1);
});
