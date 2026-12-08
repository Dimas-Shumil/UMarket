import test from 'node:test';
import assert from 'node:assert/strict';
import { issueSession, readSession, canAccessBranch, day } from '../services/account-session.service.js';
import { accessibleBranches } from '../middleware/roles.js';

// Dependency-free contract checks. Real HTTP and PostgreSQL are covered by admin-staff.
const security = { digest: (_purpose, token) => token };
test('06.1: scoped session lifetimes and read predicates', async () => {
  const sessions = [];
  const db = { session: {
    create: async ({ data }) => { const row = { ...data, id: String(sessions.length), user: data.userId ? { status: 'ACTIVE' } : null }; sessions.push(row); return row; },
    findFirst: async ({ where }) => sessions.find(row => row.scope === where.scope && row.tokenDigest === where.tokenDigest),
    updateMany: async ({ where, data }) => { Object.assign(sessions.find(row => row.id === where.id), data); return { count: 1 }; },
  } };
  const buyer = await issueSession(db, security, 'buyer');
  const staff = await issueSession(db, security, 'staff', 'ADMIN');
  const guest = await issueSession(db, security, null, 'ADMIN');
  assert.equal(+buyer.session.expiresAt - +buyer.session.createdAt, 30 * day);
  assert.equal(+buyer.session.idleExpiresAt - +buyer.session.createdAt, 7 * day);
  assert.equal(+staff.session.expiresAt - +staff.session.createdAt, 8 * 3600_000);
  assert.equal(+staff.session.idleExpiresAt - +staff.session.createdAt, 30 * 60_000);
  assert.equal(+guest.session.expiresAt - +guest.session.createdAt, 30 * 60_000);
  assert.equal(await readSession(db, security, buyer.token, 'ADMIN'), null);
  assert.equal(await readSession(db, security, staff.token), null);
  staff.session.lastSeenAt = new Date(Date.now() - 120_000);
  const refreshed = await readSession(db, security, staff.token, 'ADMIN');
  assert.ok(+refreshed.lastSeenAt > Date.now() - 10_000);
  assert.equal(+refreshed.idleExpiresAt - +refreshed.lastSeenAt, 30 * 60_000);
  staff.session.user.status = 'DISABLED';
  assert.equal(await readSession(db, security, staff.token, 'ADMIN'), null);
  assert.ok(staff.session.revokedAt instanceof Date);
});
test('06.1: branch query policy uses actual employee ID and active branches', async () => {
  assert.deepEqual(accessibleBranches({ id: 'e', role: 'OWNER' }), { active: true });
  for (const role of ['MANAGER', 'STAFF']) assert.deepEqual(accessibleBranches({ id: 'e', role }), { active: true, assignments: { some: { employeeId: 'e' } } });
  let employee = null;
  const db = { employee: { findFirst: async () => employee }, branch: { findFirst: async ({ where }) => where.id === 'assigned' || !where.assignments ? { id: where.id } : null } };
  assert.equal(await canAccessBranch(db, 'u', 'assigned', ['STAFF']), false);
  employee = { id: 'e', role: 'STAFF' };
  assert.equal(await canAccessBranch(db, 'u', 'assigned', ['STAFF']), true);
  assert.equal(await canAccessBranch(db, 'u', 'foreign', ['STAFF']), false);
  employee.role = 'OWNER';
  assert.equal(await canAccessBranch(db, 'u', 'foreign', ['OWNER']), true);
});
