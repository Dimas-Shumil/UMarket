import test from 'node:test';
import assert from 'node:assert/strict';
import { branchCreate, branchPatch } from '../controllers/branches.controller.js';

const base = { code:'A-1', name:'Первый', city:'Абакан', address:'Тест', timezone:'Asia/Krasnoyarsk' };
test('06.3: strict branch fields, coordinates, contacts and hours', () => {
  assert.ok(branchCreate.safeParse(base).success);
  const slot = { weekday:1, opensAt:'09:00', closesAt:'14:00' };
  const full = { ...base, hours:[slot, { ...slot, opensAt:'14:00', closesAt:'18:00' }] };
  assert.ok(branchCreate.safeParse(full).success);
  for (const change of [{ id:crypto.randomUUID() }, { active:false }, { version:1 }, { timezone:'Mars/South' },
    { latitude:91, longitude:10 }, { longitude:20 }, { latitude:null, longitude:10 }, { code:' ' },
    { services:['PICKUP','PICKUP'] }, { contacts:[{ kind:'email', value:'wrong' }] },
    { hours:[slot, { ...slot, opensAt:'13:59' }] }, { hours:[{ ...slot, weekday:8 }] }]) {
    assert.equal(branchCreate.safeParse({ ...base, ...change }).success, false);
  }
  assert.ok(branchPatch.safeParse({ version:1, contacts:[], hours:[] }).success);
  for (const input of [{ version:1 }, { city:'X' }, { version:1, latitude:null }]) assert.equal(branchPatch.safeParse(input).success,false);
});
