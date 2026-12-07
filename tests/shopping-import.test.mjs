import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateLegacy } from '../site/js/shopping-import.js';

test('05.5: retry the same browser snapshot after a lost response and keep demo storage', async () => {
  const values = new Map([['umarket.shopping.catalog.v1', JSON.stringify({ cart:['SKU'], favorites:['ring'] })],
    ['umarket.shopping.demo.v1','demo']]);
  let record, calls = 0, accepted = false;
  const args = { storage: { getItem: key => values.get(key), removeItem: key => values.delete(key) },
    journal: async fn => (record = fn(record)), makeId: () => 'fixed',
    context: async () => ({ csrf:'token', owner:'buyer', email:'a@example.test' }),
    confirmAccount: () => accepted, notify() {},
    send: async body => {
      assert.equal(body.importId,'fixed');assert.deepEqual(body.cart,['SKU']);
      if (++calls === 1) throw Error('lost');
      return { added:1, matched:1, missing:0 };
    } };
  await migrateLegacy(args);
  assert.equal(calls,0);
  accepted=true;
  await assert.rejects(migrateLegacy(args), /lost/);
  assert.ok(values.has('umarket.shopping.catalog.v1'));
  await migrateLegacy(args);await migrateLegacy(args);
  assert.equal(calls,2);assert.equal(values.size,1);assert.equal(values.get('umarket.shopping.demo.v1'),'demo');
});

test('05.5: an account-bound import cannot be resumed by another buyer', async () => {
  let record, owner = 'A', calls = 0;
  const args = { storage:{getItem:()=>JSON.stringify({cart:['SKU'],favorites:[]})},
    context:async()=>({owner,email:owner+'@example.test',csrf:owner}),
    journal:async fn=>(record=fn(record)), makeId:()=>'fixed', confirmAccount:()=>true,
    send:async()=>{calls++;throw Error('offline');}, notify(){} };
  await assert.rejects(migrateLegacy(args),/offline/);
  owner='B';
  await assert.rejects(migrateLegacy(args),/исходный аккаунт/);
  assert.equal(calls,1);
});
