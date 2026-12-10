import test from 'node:test';
import assert from 'node:assert/strict';
import { reservationDurationMs, canReleaseReservation, noActiveReservation } from '../services/reservation-policy.js';
import { publicStock, createCatalog } from '../services/catalog.service.js';

test('07.1: preliminary TTLs and fail-closed payment release policy', () => {
  assert.deepEqual(reservationDurationMs, { PURCHASE: 7200000, FITTING: 86400000, PICKUP: 172800000 });
  for (const state of ['NOT_STARTED', 'CONFIRMED_UNPAID']) assert.equal(canReleaseReservation(state), true);
  for (const state of ['UNKNOWN', 'PENDING', 'SUCCEEDED', null, undefined, 'FAILED']) assert.equal(canReleaseReservation(state), false);
  assert.deepEqual(publicStock.reservations, noActiveReservation.reservations);
});
test('07.1: public list, SKU detail and facets all filter active holds', async () => {
  const queries = [];
  const capture = async q => { queries.push(q.where); return []; };
  const db = { product: { findMany: capture }, item: { findMany: capture }, branch: { findMany: async () => [] },
    category: { findMany: async () => [] }, collection: { findMany: async () => [] } };
  const catalog = createCatalog({ $transaction: fn => fn(db) });
  await catalog.list(new URLSearchParams('facets=1&branch=test&item=A'));
  await catalog.detail('ring', 'A');
  assert.equal(queries.length, 3);
  for (const where of queries) assert.deepEqual((where.items?.some ?? where).reservations, { none: { status: 'ACTIVE' } });
});
