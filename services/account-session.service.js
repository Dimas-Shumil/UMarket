import { randomBytes } from 'node:crypto';
export const day = 86400_000;
export const active = (now = new Date()) => ({ revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now } });
export async function issueSession(db, security, userId = null) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now(), age = userId ? 30 * day : day;
  const session = await db.session.create({ data: {
    userId, tokenDigest: security.digest('session', token), createdAt: new Date(now), lastSeenAt: new Date(now),
    expiresAt: new Date(now + age), idleExpiresAt: new Date(now + Math.min(age, 7 * day)),
  } });
  return { token, session };
}
export async function readSession(db, security, token) {
  if (!/^[\w-]{43}$/.test(token || '')) return null;
  const session = await db.session.findFirst({ where: { tokenDigest: security.digest('session', token), ...active() },
    include: { user: { select: { status: true, email: true } } } });
  if (!session || (session.userId && session.user.status !== 'ACTIVE')) return null;
  if (session.userId && Date.now() - session.lastSeenAt.getTime() > 60_000) {
    await db.session.updateMany({ where: { id: session.id, ...active() }, data: { lastSeenAt: new Date(),
      idleExpiresAt: new Date(Math.min(+session.expiresAt, Date.now() + 7 * day)) } });
  }
  return session;
}
export async function canAccessBranch(db, userId, branchId, roles) {
  if (!userId || !branchId) return false;
  return Boolean(await db.employeeBranch.findFirst({ where: { branchId, branch: { active: true },
    employee: { userId, active: true, role: { in: roles }, user: { status: 'ACTIVE' } } }, select: { id: true } }));
}
