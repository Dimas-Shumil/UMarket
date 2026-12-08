import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schemas } from '../controllers/admin-staff.controller.js';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const data = { firstName: '  Анна ', lastName: 'Иванова', email: '  ANNA@EXAMPLE.TEST ', role: 'STAFF', branchIds: [id] };
test('06.2: strict API schemas, normalized email, limits, and unique branch assignments', () => {
  assert.deepEqual(schemas.create.parse(data), { ...data, firstName: 'Анна', email: 'anna@example.test' });
  for (const extra of [{ userId: id }, { active: true }, { passwordHash: 'secret' }, { status: 'ACTIVE' }, { role: 'CUSTOMER' }, { branchIds: [id,id] }, { branchIds: ['fake'] }]) assert.equal(schemas.create.safeParse({ ...data, ...extra }).success, false);
  assert.equal(schemas.update.safeParse({ email: 'other@example.test' }).success, false);
  assert.equal(schemas.update.safeParse({ active: true }).success, false);
  assert.equal(schemas.update.safeParse({ currentPassword: 'a' }).success, false);
  assert.equal(schemas.action.safeParse({ role: 'OWNER' }).success, false);
  assert.equal(schemas.branches.safeParse({ branchIds: [id,id] }).success, false);
  assert.deepEqual(schemas.list.parse({}), { page: 1, limit: 20 });
  for (const query of [{ page: '0' }, { page: ['1','2'] }, { limit: '101' }, { status: 'UNKNOWN' }, { role: 'CUSTOMER' }, { arbitrary: '1' }]) assert.equal(schemas.list.safeParse(query).success, false);
  assert.equal(schemas.consume.safeParse({ id, secret: 'a'.repeat(43), password: 'short' }).success, false);
  assert.equal(schemas.consume.safeParse({ id, secret: 'a'.repeat(43), password: 'a'.repeat(12), role: 'OWNER' }).success, false);
});
