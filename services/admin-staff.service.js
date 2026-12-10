import { randomBytes, randomUUID } from 'node:crypto';
import { equal, hashPassword, verifyPassword } from '../config/auth.js';
import { active } from './account-session.service.js';
import { reject } from './auth.service.js';

const staffPurposes = ['STAFF_INVITATION', 'STAFF_RESET_PASSWORD'];
const passwordPurposes = [...staffPurposes, 'RESET_PASSWORD'];
const select = {
  id: true, userId: true, firstName: true, lastName: true, role: true, active: true, createdAt: true, updatedAt: true,
  user: { select: { email: true, status: true } },
  assignments: { select: { branch: { select: { id: true, name: true, code: true, active: true } } }, orderBy: { branchId: 'asc' } },
};
const visible = { deletedAt: null };
const workingOwner = { ...visible, role: 'OWNER', active: true, user: { status: 'ACTIVE' } };
const statusOf = e => !e.active || e.user.status === 'DISABLED' ? 'DISABLED' : e.user.status === 'PENDING' ? 'PENDING' : 'ACTIVE';
const publicEmployee = e => ({ id: e.id, firstName: e.firstName, lastName: e.lastName, email: e.user.email,
  role: e.role, status: statusOf(e), accountStatus: e.user.status, branches: e.role === 'OWNER' ? [] : e.assignments.map(a => a.branch),
  createdAt: e.createdAt, updatedAt: e.updatedAt });
const lockOwner = tx => tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('umarket:first-owner', 601))`;
async function lockEmails(tx, emails) {
  for (const email of [...new Set(emails)].sort()) await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${email}, 0))`;
}
const transaction = (db, fn) => db.$transaction(fn, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 });
async function audit(tx, actorId, id, action, requestId, changes = {}) {
  await tx.auditEvent.create({ data: { actorId, objectType: 'Employee', objectId: id, action, requestId, changes } });
}
async function revoke(tx, employee, actorId, requestId, all = false) {
  const { count } = await tx.session.updateMany({ where: { userId: employee.userId, revokedAt: null, ...(all ? {} : { scope: 'ADMIN' }) }, data: { revokedAt: new Date() } });
  await audit(tx, actorId, employee.id, 'EMPLOYEE_SESSIONS_REVOKED', requestId, { count, scope: all ? 'ALL' : 'ADMIN' });
}
async function invalidate(tx, userId, purposes = staffPurposes) {
  await tx.authChallenge.updateMany({ where: { userId, purpose: { in: purposes }, consumedAt: null }, data: { consumedAt: new Date(), secretDigest: 'consumed' } });
}
async function invite(tx, security, employee, purpose) {
  const now = new Date();
  const recent = await tx.authChallenge.findMany({ where: { userId: employee.userId, purpose, createdAt: { gt: new Date(+now - 3600000) } }, orderBy: { createdAt: 'desc' }, take: 5 });
  if (recent.length >= 5 || (recent[0] && +now - +recent[0].createdAt < 60000)) reject(429);
  await invalidate(tx, employee.userId, [purpose]);
  const id = randomUUID(), secret = randomBytes(32).toString('base64url');
  await tx.authChallenge.create({ data: { id, userId: employee.userId, targetEmail: employee.user.email, purpose,
    secretDigest: security.digest('challenge:' + id, secret), expiresAt: new Date(+now + (purpose === 'STAFF_INVITATION' ? 86400000 : 1800000)) } });
  await tx.outboxMessage.create({ data: { kind: 'AUTH_EMAIL', operationId: id, dedupKey: 'auth:' + id,
    payload: security.seal({ address: employee.user.email, secret }) } });
}
async function validBranches(tx, ids) {
  if (!ids.length) return;
  // The row lock also serializes future branch deactivation against assignment.
  const rows = await tx.branch.findMany({ where: { id: { in: ids }, active: true }, select: { id: true } });
  if (rows.length !== ids.length) reject(400);
  for (const id of [...ids].sort()) {
    const locked = await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${id}::uuid AND active FOR SHARE`;
    if (!locked.length) reject(400);
  }
}
async function replaceBranches(tx, e, ids, actorId, requestId) {
  if (e.role === 'OWNER' && ids.length) reject(400);
  await validBranches(tx, ids);
  const before = e.assignments.map(a => a.branch.id).sort(), after = [...ids].sort();
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await tx.employeeBranch.deleteMany({ where: { employeeId: e.id } });
  if (ids.length) await tx.employeeBranch.createMany({ data: ids.map(branchId => ({ employeeId: e.id, branchId })) });
  await tx.employee.update({ where: { id: e.id }, data: { updatedAt: new Date() } });
  await audit(tx, actorId, e.id, 'EMPLOYEE_BRANCHES_CHANGED', requestId, { before, after });
}
async function requirePassword(actor, password) {
  if (!password || !await verifyPassword(password, actor.user.passwordHash)) reject(403);
}
async function protectOwner(tx, actor, target) {
  if (target.role !== 'OWNER') return;
  if (target.id === actor.id) reject(409);
  if (target.active && target.user.status === 'ACTIVE' && await tx.employee.count({ where: workingOwner }) <= 1) reject(409);
}

const staffTransaction = (db, session, targetId, extraEmail, fn, ownerOnly) => transaction(db, async tx => {
    if (!session?.userId || session.scope !== 'ADMIN') reject(401);
    await lockOwner(tx);
    const actorKey = await tx.user.findUnique({ where: { id: session.userId }, select: { emailKey: true } });
    const targetKey = targetId ? await tx.employee.findUnique({ where: { id: targetId }, select: { user: { select: { emailKey: true } } } }) : null;
    if (!actorKey) reject(401);
    await lockEmails(tx, [actorKey.emailKey, ...(targetKey ? [targetKey.user.emailKey] : []), ...(extraEmail ? [extraEmail] : [])]);
    const locked = await tx.$queryRaw`SELECT id FROM "Session" WHERE id=${session.id}::uuid FOR UPDATE`;
    if (!locked.length || !await tx.session.findFirst({ where: { id: session.id, userId: session.userId, scope: 'ADMIN', ...active() }, select: { id: true } })) reject(401);
    const actor = await tx.employee.findFirst({ where: { userId: session.userId, ...(ownerOnly ? workingOwner : { ...visible, active: true, user: { status: 'ACTIVE' } }) },
      ...(ownerOnly && { include: { user: { select: { passwordHash: true } } } }) });
    if (!actor) reject(403);
    const target = targetId ? await tx.employee.findFirst({ where: { id: targetId, ...visible }, select }) : null;
    if (targetId && !target) reject(404);
    return fn(tx, actor, target);
  });

export const ownerTransaction = (db, session, targetId, extraEmail, fn) => staffTransaction(db, session, targetId, extraEmail, fn, true);
export const inventoryTransaction = (db, session, fn) => staffTransaction(db, session, null, null, fn, false);

export function staffService(db, security) {
  // Every owner mutation uses the bootstrap lock and the same email lock as login/password reset.
  // Re-read the actor and lock its session AFTER acquiring locks, never trust middleware snapshots.
  const read = (tx, id) => tx.employee.findUniqueOrThrow({ where: { id }, select }).then(publicEmployee);
  return {
    list: (session, filters) => ownerTransaction(db, session, null, null, async tx => {
      const { q, role, branchId, status, page, limit } = filters;
      const and = [];
      if (q) and.push({ OR: [{ user: { email: { contains: q, mode: 'insensitive' } } }, { AND: q.split(/\s+/).slice(0, 20).map(term => ({ OR: ['firstName','lastName'].map(field => ({ [field]: { contains: term, mode: 'insensitive' } })) })) }] });
      if (role) and.push({ role });
      if (branchId) and.push({ OR: [{ role: 'OWNER', ...(await tx.branch.count({ where: { id: branchId, active: true } }) ? {} : { id: { in: [] } }) }, { role: { not: 'OWNER' }, assignments: { some: { branchId } } }] });
      if (status === 'DISABLED') and.push({ OR: [{ active: false }, { user: { status: 'DISABLED' } }] });
      if (status === 'ACTIVE' || status === 'PENDING') and.push({ active: true, user: { status } });
      const where = { ...visible, AND: and };
      const [total, rows, all, enabled, pending] = await Promise.all([
        tx.employee.count({ where }), tx.employee.findMany({ where, select, skip: (page - 1) * limit, take: limit, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }] }),
        tx.employee.count({ where: visible }), tx.employee.count({ where: { ...visible, active: true, user: { status: 'ACTIVE' } } }), tx.employee.count({ where: { ...visible, active: true, user: { status: 'PENDING' } } }),
      ]);
      return { employees: rows.map(publicEmployee), total, page, limit, metrics: { all, active: enabled, pending, disabled: all - enabled - pending } };
    }),
    detail: (session, id) => ownerTransaction(db, session, id, null, (_tx, _actor, e) => publicEmployee(e)),
    async create(session, input, requestId) {
      // Random unusable initial password; no plaintext credential is issued or stored.
      const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
      return ownerTransaction(db, session, null, input.email, async (tx, actor) => {
        if (input.role === 'OWNER') await requirePassword(actor, input.currentPassword);
        if (await tx.user.findUnique({ where: { emailKey: input.email }, select: { id: true } })) reject(409);
        if (input.role === 'OWNER' && input.branchIds.length) reject(400);
        await validBranches(tx, input.branchIds);
        const e = await tx.employee.create({ data: { firstName: input.firstName, lastName: input.lastName, role: input.role,
          user: { create: { email: input.email, emailKey: input.email, passwordHash, status: 'PENDING' } },
          assignments: { create: input.branchIds.map(branchId => ({ branchId })) } }, select });
        await invite(tx, security, e, 'STAFF_INVITATION');
        await audit(tx, actor.id, e.id, 'EMPLOYEE_CREATED', requestId, { role: e.role, branchIds: input.branchIds });
        if (input.branchIds.length) await audit(tx, actor.id, e.id, 'EMPLOYEE_BRANCHES_CHANGED', requestId, { before: [], after: input.branchIds });
        return publicEmployee(e);
      });
    },
    update: (session, id, input, requestId) => ownerTransaction(db, session, id, null, async (tx, actor, e) => {
      const roleChanged = input.role !== undefined && input.role !== e.role;
      if (roleChanged && (e.role === 'OWNER' || input.role === 'OWNER')) {
        await requirePassword(actor, input.currentPassword);
        if (e.role === 'OWNER') await protectOwner(tx, actor, e);
      }
      const profile = {};
      for (const key of ['firstName', 'lastName']) if (input[key] !== undefined && input[key] !== e[key]) profile[key] = input[key];
      if (roleChanged && input.role === 'OWNER') await replaceBranches(tx, e, [], actor.id, requestId);
      if (roleChanged) {
        await tx.employee.update({ where: { id }, data: { role: input.role } });
        await invalidate(tx, e.userId, ['STAFF_RESET_PASSWORD']);
        await revoke(tx, e, actor.id, requestId);
        await audit(tx, actor.id, id, 'EMPLOYEE_ROLE_CHANGED', requestId, { before: e.role, after: input.role });
      }
      if (Object.keys(profile).length) {
        await tx.employee.update({ where: { id }, data: profile });
        await audit(tx, actor.id, id, 'EMPLOYEE_UPDATED', requestId, { fields: Object.keys(profile) });
      }
      return read(tx, id);
    }),
    branches: (session, id, ids, requestId) => ownerTransaction(db, session, id, null, async (tx, actor, e) => {
      if (e.role === 'OWNER') reject(409);
      await replaceBranches(tx, e, ids, actor.id, requestId); return read(tx, id);
    }),
    action: (session, id, action, password, requestId) => ownerTransaction(db, session, id, null, async (tx, actor, e) => {
      if (e.role === 'OWNER') await requirePassword(actor, password);
      if (action === 'disable') {
        if (!e.active) reject(409);
        await protectOwner(tx, actor, e);
        await tx.employee.update({ where: { id }, data: { active: false } });
        await invalidate(tx, e.userId); await revoke(tx, e, actor.id, requestId);
        await audit(tx, actor.id, id, 'EMPLOYEE_DISABLED', requestId);
      } else if (action === 'activate') {
        if (e.active || e.user.status === 'DISABLED') reject(409);
        await tx.employee.update({ where: { id }, data: { active: true } });
        await revoke(tx, e, actor.id, requestId);
        await audit(tx, actor.id, id, 'EMPLOYEE_ACTIVATED', requestId);
        // A pending employee remains pending until a new invitation is accepted.
      } else if (action === 'invite' || action === 'reset-password') {
        const pending = action === 'invite';
        if (!e.active || e.user.status !== (pending ? 'PENDING' : 'ACTIVE')) reject(409);
        await invite(tx, security, e, pending ? 'STAFF_INVITATION' : 'STAFF_RESET_PASSWORD');
        await audit(tx, actor.id, id, pending ? 'EMPLOYEE_INVITATION_REISSUED' : 'EMPLOYEE_PASSWORD_RESET_REQUESTED', requestId);
      } else if (action === 'revoke-sessions') {
        await revoke(tx, e, actor.id, requestId);
      } else reject(400);
      return read(tx, id);
    }),
    remove: (session, id, password, requestId) => ownerTransaction(db, session, id, null, async (tx, actor, e) => {
      if (e.role === 'OWNER') await requirePassword(actor, password);
      await protectOwner(tx, actor, e);
      // Never delete an identity that has customer data, session history or immutable actor references.
      // This also keeps former staff available to future inventory and sales history.
      const [customer, sessions, events, prices] = await Promise.all([
        tx.customerProfile.count({ where: { userId: e.userId } }),
        tx.session.count({ where: { userId: e.userId } }),
        tx.auditEvent.count({ where: { actorId: id } }),
        tx.itemPriceHistory.count({ where: { actorId: id } }),
      ]);
      const archive = Boolean(customer || sessions || events || prices || e.user.status !== 'PENDING');
      const challenges = await tx.authChallenge.findMany({ where: { userId: e.userId,
        ...(archive ? { purpose: { in: staffPurposes } } : {}) }, select: { id: true } });
      await invalidate(tx, e.userId);
      if (challenges.length) await tx.outboxMessage.updateMany({ where: { kind: 'AUTH_EMAIL',
        operationId: { in: challenges.map(c => c.id) }, status: { in: ['PENDING', 'PROCESSING'] } },
        data: { status: 'FAILED', payload: {}, lockedUntil: null, lastErrorCode: 'OBSOLETE' } });
      await revoke(tx, e, actor.id, requestId);
      await tx.employeeBranch.deleteMany({ where: { employeeId: id } });
      if (archive) {
        await tx.employee.update({ where: { id }, data: { active: false, deletedAt: new Date() } });
      } else {
        await tx.authChallenge.deleteMany({ where: { userId: e.userId } });
        await tx.employee.delete({ where: { id } });
        await tx.user.delete({ where: { id: e.userId } });
      }
      await audit(tx, actor.id, id, 'EMPLOYEE_DELETED', requestId, {
        mode: archive ? 'ARCHIVED' : 'PURGED', role: e.role, branchIds: e.assignments.map(a => a.branch.id),
      });
      return { mode: archive ? 'ARCHIVED' : 'PURGED' };
    }),
    async recovery(email, requestId) {
      // Enumeration-neutral, scoped self-service recovery (including the sole OWNER).
      // Only a valid mailbox can complete the operation; disabled/pending staff are ignored.
      await transaction(db, async tx => {
        await lockOwner(tx); await lockEmails(tx, [email]);
        const e = await tx.employee.findFirst({ where: { active: true, user: { emailKey: email, status: 'ACTIVE' } }, select });
        if (!e) return;
        try { await invite(tx, security, e, 'STAFF_RESET_PASSWORD'); }
        catch (error) { if (error.status === 429) return; throw error; }
        await audit(tx, null, e.id, 'EMPLOYEE_PASSWORD_RESET_REQUESTED', requestId, { source: 'self-service' });
      });
    },
    async consume(input, purpose, requestId) {
      const target = await db.authChallenge.findUnique({ where: { id: input.id }, select: { user: { select: { emailKey: true } } } });
      if (!target) return false;
      return transaction(db, async tx => {
        await lockOwner(tx); await lockEmails(tx, [target.user.emailKey]);
        const pending = purpose === 'STAFF_INVITATION';
        const challenge = await tx.authChallenge.findFirst({ where: { id: input.id, purpose, consumedAt: null, attempts: { lt: 5 }, expiresAt: { gt: new Date() },
          user: { emailKey: target.user.emailKey, status: pending ? 'PENDING' : 'ACTIVE', employee: { active: true } } },
          include: { user: { select: { email: true, employee: { select: { id: true, userId: true } } } } } });
        if (!challenge || challenge.targetEmail !== challenge.user.email) return false;
        if (!equal(security.digest('challenge:' + challenge.id, input.secret), challenge.secretDigest)) {
          await tx.authChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } }); return false;
        }
        const now = new Date(), employee = challenge.user.employee;
        await tx.user.update({ where: { id: challenge.userId }, data: { passwordHash: await hashPassword(input.password), ...(pending ? { status: 'ACTIVE', emailVerifiedAt: now } : {}) } });
        await invalidate(tx, challenge.userId, passwordPurposes);
        await revoke(tx, employee, employee.id, requestId, true);
        await audit(tx, employee.id, employee.id, pending ? 'EMPLOYEE_INVITATION_ACCEPTED' : 'EMPLOYEE_PASSWORD_RESET_COMPLETED', requestId);
        return true;
      });
    },
  };
}
