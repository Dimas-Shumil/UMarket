import { randomBytes } from 'node:crypto';
import { accessibleBranches } from '../middleware/roles.js';
export const day = 86400_000;
export const active = (now = new Date()) => ({ revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now } });
export async function issueSession(db, security, userId = null, scope = 'BUYER') {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now(), age = scope === 'ADMIN' ? (userId ? 8 * 3600_000 : 30 * 60_000) : userId ? 30 * day : day;
  const idle = scope === 'ADMIN' ? 30 * 60_000 : 7 * day;
  const session = await db.session.create({ data: {
    userId, scope, tokenDigest: security.digest('session', token), createdAt: new Date(now), lastSeenAt: new Date(now),
    expiresAt: new Date(now + age), idleExpiresAt: new Date(now + Math.min(age, idle)),
  } });
  return { token, session };
}
export async function readSession(db, security, token, scope = 'BUYER') {
  if (!/^[\w-]{43}$/.test(token || '')) return null;
  const session = await db.session.findFirst({ where: { scope, tokenDigest: security.digest('session', token), ...active() },
    include: { user: { select: { status: true, email: true } } } });
  if (!session) return null;
  if (session.userId && session.user?.status !== 'ACTIVE') {
    if (scope === 'ADMIN') await db.session.updateMany({ where: { id: session.id, scope, revokedAt: null }, data: { revokedAt: new Date() } });
    return null;
  }
  if (session.userId && Date.now() - session.lastSeenAt.getTime() > 60_000) {
    const now = new Date();
    const idleExpiresAt = new Date(Math.min(+session.expiresAt, +now + (scope === 'ADMIN' ? 30 * 60_000 : 7 * day)));
    const refreshed = await db.session.updateMany({ where: { id: session.id, scope, ...active(now) }, data: { lastSeenAt: now, idleExpiresAt } });
    if (!refreshed.count) return null;
    return { ...session, lastSeenAt: now, idleExpiresAt };
  }
  return session;
}
export async function canAccessBranch(db, userId, branchId, roles) {
  if (!userId || !branchId) return false;
  const employee = await db.employee.findFirst({ where: { userId, active: true, role: { in: roles }, user: { status: 'ACTIVE' } } });
  if (!employee) return false;
  return Boolean(await db.branch.findFirst({ where: { id: branchId, ...accessibleBranches(employee) }, select: { id: true } }));
}
