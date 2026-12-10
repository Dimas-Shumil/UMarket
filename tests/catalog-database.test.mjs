import { sellFixture,transitFixture } from './helpers/trade-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { loadEnv } from '../config/env.js';
import { createDatabase } from '../lib/prisma.js';
import { createCatalog } from '../services/catalog.service.js';
import { createApp } from '../app.js';

test('05.4: public catalog and item availability on PostgreSQL', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  const env = loadEnv();
  const database = createDatabase(env);
  const rollback = new Error('rollback catalog fixtures');
  try {
    await database.connect();
    await assert.rejects(database.prisma.$transaction(async tx => {
      // Reuse a single snapshot so temporary rows and updates roll back together.
      const source = createCatalog({ $transaction: read => read(tx) });
      const app = createApp({
        env: { ...env, NODE_ENV: 'production', CATALOG_DEMO: true, APP_URL: 'https://store.example', LOG_LEVEL: 'silent' },
        probe: database.probe, catalog: source,
      });
      const server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const get = path => fetch('http://127.0.0.1:' + server.address().port + path);
      const list = async query => {
        const response = await get('/api/catalog' + (query ? '?' + query : ''));
        assert.equal(response.status, 200, await response.clone().text());
        return response.json();
      };
      try {
        await tx.product.updateMany({ where: { status: 'PUBLISHED' }, data: { status: 'ARCHIVED' } });
        const empty = await list();
        assert.equal(empty.demo, false);
        assert.equal(empty.ready, true);
        assert.deepEqual(empty.products, []);
        const firstBranch = await tx.branch.findUniqueOrThrow({ where: { code: 'abakan-piryatinskaya' } });
        const secondBranch = await tx.branch.findUniqueOrThrow({ where: { code: 'abakan-chertygasheva' } });
        const token = 'i' + crypto.randomUUID();
        const hiddenBranch = await tx.branch.create({ data: {
          code: token, name: 'Служебное место', city: 'Абакан', address: 'Тест', timezone: 'Asia/Krasnoyarsk', active: true,
        } });
        const category = await tx.category.create({ data: { slug: token, name: 'Кольца', status: 'PUBLISHED' } });
        const collection = await tx.collection.create({ data: { slug: token, name: 'Тестовая коллекция', status: 'PUBLISHED' } });
        const product = (suffix, status = 'PUBLISHED') => tx.product.create({
          data: { slug: token + '-' + suffix, name: 'Кольцо ' + suffix, status, categoryId: category.id,
            collections: { create: { collectionId: collection.id } } },
        });
        const ring = await product('ring');
        const related = await product('related');
        const sold = await product('sold');
        const draft = await product('draft', 'DRAFT');
        const archive = await product('archived', 'ARCHIVED');
        const inactive = await product('inactive');
        const sku = suffix => (token + '-' + suffix).toUpperCase();
        const item = (owner, suffix, branchId, priceKopecks, extra = {}) => tx.item.create({
          data: { sku: sku(suffix), productId: owner.id, branchId, priceKopecks, status: 'AT_BRANCH',
            condition: 'NEW', metal: 'Золото', weightGrams: '3.2', ...extra },
        });
        await item(ring, 'cheap', firstBranch.id, 6900000n);
        const expensive = await item(ring, 'expensive', secondBranch.id, 7900001n, {
          condition: 'USED', sizeValue: '17.5', sizeUnit: 'мм', uin: token,
          stones: { create: { kind: 'Изумруд', carats: '0.5', characteristics: { privateNote: 'internal' } } },
        });
        const transit=await item(ring,'transit',secondBranch.id,100000n);await transitFixture(tx,{id:transit.id},firstBranch.id);
        await item(related, 'related', firstBranch.id, null);
        const soldItem = await item(sold, 'sold', firstBranch.id, 100000n);
        await sellFixture(tx,{id:soldItem.id});
        await item(draft, 'draft', firstBranch.id, 100000n);
        await item(archive, 'archived', firstBranch.id, 100000n);
        await item(inactive, 'inactive', hiddenBranch.id, 100000n);
        // Simulate pre-06.3 stock left at an inactive location.
        await tx.branch.update({ where: { id: hiddenBranch.id }, data: { active: false } });
        const asset = (key, access, mimeType = 'image/webp') => tx.asset.create({
          data: { objectKey: key, access, mimeType, sizeBytes: 123n, checksum: token },
        });
        const photo = await asset('site/images/products/' + token + '.webp', 'PUBLIC');
        const privatePhoto = await asset('site/images/products/' + token + '-private.webp', 'PRIVATE');
        const wrongPath = await asset('/uploads/' + token + '.webp', 'PUBLIC');
        await tx.itemMedia.createMany({ data: [photo, privatePhoto, wrongPath].map(({ id }, position) => ({
          itemId: expensive.id, assetId: id, kind: 'photo', position,
        })) });
        await tx.itemDocument.create({ data: { itemId: expensive.id, assetId: photo.id, kind: 'certificate' } });

        const all = await list('facets=1');
        assert.equal(all.products.length, 2);
        assert.ok(!all.branches.some(branch => branch.id === hiddenBranch.code));
        assert.deepEqual(all.facets.size, ['17.5']);
        assert.deepEqual(all.facets.stones, ['Изумруд']);
        assert.equal(all.products.find(row => row.slug === ring.slug).price, 6900000);
        const query = new URLSearchParams({ branch: secondBranch.code, category: category.slug, collection: collection.slug, condition: 'used', size: '17.5', stones: 'Цветные камни', q: 'кольцо', min: '79000.01', weightMin: '3.2' });
        const filtered = await list(query.toString());
        assert.deepEqual(filtered.products.map(row => [row.slug,row.sku,row.price,row.branches]), [[ring.slug, expensive.sku, 7900001, [secondBranch.code]]]);
        assert.deepEqual(filtered.products[0].photos, ['/' + photo.objectKey]);
        const publicJson = JSON.stringify(filtered);
        for (const privateValue of [privatePhoto.objectKey, wrongPath.objectKey, '"uin"', '"checksum"', '"documents"', '"privateNote"', '"branchId"']) {
          assert.ok(!publicJson.includes(privateValue), privateValue);
        }
        query.set('max', '79000.00');
        assert.deepEqual((await list(query.toString())).products, []);
        const lookup = new URLSearchParams([['item', expensive.sku], ['item', sku('cheap')]]);
        assert.equal((await list(lookup.toString())).products.length, 2);
        const url = '/api/catalog/' + ring.slug;
        assert.equal((await (await get(url)).json()).product.sku, sku('cheap'));
        const detail = await (await get(url + '?item=' + expensive.sku)).json();
        assert.equal(detail.product.price, 7900001);
        assert.deepEqual(detail.product.branches, [secondBranch.code]);
        assert.deepEqual(detail.related.map(row => [row.slug, row.price, row.photos]), [[related.slug, null, []]]);
        for (const hidden of [inactive, sold, draft, archive, { slug: 'unknown' }]) {
          assert.equal((await get('/api/catalog/' + hidden.slug)).status, 404);
          assert.equal((await get('/product/' + hidden.slug)).status, 404);
        }
        assert.equal((await get('/product/' + ring.slug + '?item=' + expensive.sku)).status, 200);
        const unavailable = await get(url + '?item=' + sku('transit'));
        assert.equal(unavailable.status, 404);
        assert.equal((await unavailable.json()).alternative, true);
        await sellFixture(tx,{id:expensive.id});
        assert.equal((await get('/product/' + ring.slug + '?item=' + expensive.sku)).status, 404);
        assert.deepEqual((await list('branch=' + secondBranch.code)).products, []);
      } finally {
        await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      }
      throw rollback;
    }, { timeout: 20000 }), error => error === rollback);
  } finally {
    await database.disconnect();
  }
});
