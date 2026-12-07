import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../app.js';
import { money, productHref, selectProducts } from '../site/js/catalog-model.js';
import { cartSummary } from '../site/js/shopping-state.js';

const env = { NODE_ENV: 'development', LOG_LEVEL: 'silent', APP_URL: 'http://localhost:3000' };

test('catalog stays separate from preview and reports read failures for HTML and API', async t => {
  const calls = [];
  const catalog = {
    list(params) {
      calls.push(params);
      if (params.get('q') === 'offline') throw new Error('test database failure with internal details');
      return { demo: false, ready: true, products: [], branches: [] };
    },
    detail(slug, item) {
      calls.push([slug, item]);
      throw new Error('test database failure with internal details');
    },
  };
  const server = createApp({ env, probe: async () => 1, catalog }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const get = path => fetch('http://127.0.0.1:' + server.address().port + path);

  const empty = await get('/api/catalog?branch=one&item=A%2B1&item=B');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { demo: false, ready: true, products: [], branches: [] });
  assert.deepEqual(calls[0].getAll('item'), ['A+1', 'B']);
  assert.equal(calls[0].get('branch'), 'one');
  const mode = await get('/site/js/catalog-mode.js');
  assert.match(await mode.text(), /demoCatalog = false/);
  const api = await get('/api/catalog?offline=1&q=offline');
  assert.equal(api.status, 503);
  assert.equal(api.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await api.json(), { error: { code: 'CATALOG_UNAVAILABLE', message: 'Каталог временно недоступен. Попробуйте ещё раз.' } });
  assert.equal((await get('/api/catalog/ring?item=A&item=B')).status, 400);
  assert.equal((await get('/api/catalog/ring?item=%00')).status, 400);
  const product = await get('/product/ring?item=A%2B1');
  assert.equal(product.status, 503);
  assert.match(await product.text(), /data-product-status/);
  assert.deepEqual(calls.at(-1), ['ring', 'A+1']);
});

test('public URLs carry the selected item and cart totals keep exact kopecks', () => {
  const ring = { slug: 'ring', item: 'R+2', price: '9007199254740993', branches: ['branch2'] };
  const first = { slug: 'ring', item: 'R-1', price: 25007, branches: ['branch1'] };
  const href = new URL(productHref(ring, '/history?branch=branch2&view=compact'), 'https://store.example');
  assert.equal(href.pathname, '/product/ring');
  assert.equal(href.searchParams.get('item'), 'R+2');
  assert.equal(href.searchParams.get('from'), '/history?branch=branch2&view=compact');
  assert.deepEqual(cartSummary(['R+2', 'R-1', 'gone'], [first, ring]), {
    total: '9007199254766000', blocked: 1,
    items: [{ id: 'R+2', product: ring }, { id: 'R-1', product: first }, { id: 'gone', product: null }],
  });
  assert.match(money(7900000), /^79\s000\s₽$/);
  assert.match(money(10), /^0,1\s₽$/);
  assert.match(money(0), /^0\s₽$/);
  assert.match(money(ring.price), /90\s071\s992\s547\s409,93\s₽/);
  const products = [ring, first].map(item => ({ ...item, collections: [] }));
  const params = new URLSearchParams({ min: '90071992547409.931', sort: 'price-asc' });
  assert.deepEqual(selectProducts(products, params), []);
  params.set('min', '90071992547409.930');
  assert.deepEqual(selectProducts(products, params).map(item => item.item), ['R+2']);
});
