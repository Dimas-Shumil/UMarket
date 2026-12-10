import { lockedSession, mergeGuest } from './shopping.service.js';
import { randomInt, randomBytes, randomUUID } from 'node:crypto';
import { equal, hashPassword, verifyPassword } from '../config/auth.js';
import { active, issueSession } from './account-session.service.js';

export const consentCode = 'personal-data-consent';
export const published = { status: 'PUBLISHED', document: { code: consentCode } };
const minute = 60_000;
export function reject(status) { throw Object.assign(new Error('Auth request rejected'), { status }); }
async function lockEmail(tx, email) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${email}, 0))`;
}
async function enqueue(tx, security, user, purpose, registration) {
  const now = new Date();
  const recent = await tx.authChallenge.findMany({ where: { userId: user.id, purpose, createdAt: { gt: new Date(+now - 60 * minute) } },
    orderBy: { createdAt: 'desc' }, take: 5 });
  if (recent.length >= 5 || (recent[0] && +now - recent[0].createdAt < minute)) return;
  // Only the browser that submitted the registration may resend its verification.
  if (purpose === 'VERIFY_EMAIL' && !registration.passwordHash) {
    const last = await tx.authChallenge.findFirst({ where: { userId: user.id, purpose, consumedAt: null }, orderBy: { createdAt: 'desc' } });
    if (!last) return;
    const [, browser, stagedHash] = last.secretDigest.split('|');
    if (browser !== registration.browser) return;
    registration = { browser, passwordHash: stagedHash };
  }
  await tx.authChallenge.updateMany({ where: { userId: user.id, purpose, consumedAt: null }, data: { consumedAt: now } });
  const verify = purpose === 'VERIFY_EMAIL', id = randomUUID();
  const secret = verify ? String(randomInt(1000000)).padStart(6, '0') : randomBytes(32).toString('base64url');
  await tx.authChallenge.create({ data: { id, userId: user.id, purpose, targetEmail: user.email,
    secretDigest: [security.digest('challenge:' + id, secret), ...(verify ? [registration.browser, registration.passwordHash] : [])].join('|'), expiresAt: new Date(+now + (verify ? 10 : 30) * minute) } });
  await tx.outboxMessage.create({ data: { kind: 'AUTH_EMAIL', operationId: id, dedupKey: 'auth:' + id,
    payload: security.seal({ address: user.email, secret }) } });
  return true;
}
export function authService(db, security) {
  const dummy = hashPassword(randomBytes(32).toString('hex'));
  return {
    async register({ email, password, versionId }, sessionId) {
      const passwordHash = await hashPassword(password);
      await db.$transaction(async tx => {
        await lockEmail(tx, email);
        const versions = await tx.$queryRaw`SELECT v.id FROM "LegalVersion" v JOIN "LegalDocument" d ON d.id=v."documentId"
          WHERE d.code=${consentCode} AND v.status='PUBLISHED' FOR SHARE OF v,d`;
        if (!versions.length) reject(503);
        if (versions[0].id !== versionId) reject(409);
        let user = await tx.user.findUnique({ where: { emailKey: email }, include: { profile: true } });
        if (user && (user.status !== 'PENDING' || !user.profile)) return;
        if (!user) user = await tx.user.create({ data: { email, emailKey: email, passwordHash, profile: { create: {} } }, include: { profile: true } });
        const issued = await enqueue(tx, security, user, 'VERIFY_EMAIL', { browser: security.digest('registration', sessionId), passwordHash });
        if (issued) await tx.consentEvent.create({ data: { customerId: user.profile.id, versionId, purpose: consentCode, action: 'ACCEPT' } });
      });
    },
    async request(email, purpose, sessionId) {
      await db.$transaction(async tx => {
        await lockEmail(tx, email);
        const user = await tx.user.findUnique({ where: { emailKey: email }, include: { profile: true } });
        if (user?.profile && user.status === (purpose === 'VERIFY_EMAIL' ? 'PENDING' : 'ACTIVE')) await enqueue(tx, security, user, purpose, { browser: security.digest('registration', sessionId) });
      });
    },
    async consume({ email, id, secret, password }, sessionId) {
      const purpose = id ? 'RESET_PASSWORD' : 'VERIFY_EMAIL';
      const target = id ? await db.authChallenge.findUnique({ where: { id }, select: { user: { select: { emailKey: true } } } }) : null;
      const key = id ? target?.user.emailKey : email;
      if (!key) return false;
      return db.$transaction(async tx => {
        await lockEmail(tx, key);
        const challenge = await tx.authChallenge.findFirst({ where: { ...(id ? { id } : {}), purpose, consumedAt: null,
          attempts: { lt: 5 }, expiresAt: { gt: new Date() }, user: { emailKey: key, status: id ? 'ACTIVE' : 'PENDING', profile: { isNot: null } } },
          orderBy: { createdAt: 'desc' } });
        if (!challenge) return false;
        const [digest, browser, stagedHash] = challenge.secretDigest.split('|');
        if (!id && browser !== security.digest('registration', sessionId)) return false;
        if (!equal(security.digest('challenge:' + challenge.id, secret), digest)) {
          await tx.authChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
          return false;
        }
        const now = new Date();
        await tx.authChallenge.update({ where: { id: challenge.id }, data: { consumedAt: now, secretDigest: 'consumed' } });
        await tx.user.update({ where: { id: challenge.userId }, data: id ? { passwordHash: await hashPassword(password) } : { status: 'ACTIVE', emailVerifiedAt: now, passwordHash: stagedHash } });
        if (id) {
          await tx.authChallenge.updateMany({ where: { userId: challenge.userId, purpose: { in: ['RESET_PASSWORD','STAFF_RESET_PASSWORD'] }, consumedAt: null }, data: { consumedAt: now, secretDigest: 'consumed' } });
          await tx.session.updateMany({ where: { userId: challenge.userId, revokedAt: null }, data: { revokedAt: now } });
        }
        return true;
      });
    },
    async changePassword(session,current,password){
      const user=await db.user.findUnique({where:{id:session.userId}});
      if(!user||!await verifyPassword(current,user.passwordHash))reject(401);
      const passwordHash=await hashPassword(password);
      return db.$transaction(async tx=>{
        await lockEmail(tx,user.emailKey);const fresh=await lockedSession(tx,session.id);
        const found=await tx.user.findUnique({where:{id:user.id}});
        if(fresh.userId!==user.id||found.status!=='ACTIVE'||found.passwordHash!==user.passwordHash)reject(401);
        await tx.user.update({where:{id:user.id},data:{passwordHash}});
        await tx.authChallenge.updateMany({where:{userId:user.id,purpose:{in:['RESET_PASSWORD','STAFF_RESET_PASSWORD']},consumedAt:null},data:{consumedAt:new Date(),secretDigest:'consumed'}});
        await tx.session.updateMany({where:{userId:user.id,revokedAt:null},data:{revokedAt:new Date()}});
        return issueSession(tx,security,user.id,'BUYER');
      });
    },
    async revokeOthers(session){
      const user=await db.user.findUnique({where:{id:session.userId}});if(!user)reject(401);
      await db.$transaction(async tx=>{await lockEmail(tx,user.emailKey);const fresh=await lockedSession(tx,session.id);if(fresh.userId!==user.id)reject(401);await tx.session.updateMany({where:{userId:user.id,scope:'BUYER',id:{not:session.id},revokedAt:null},data:{revokedAt:new Date()}});});
    },
    async login(email, password, oldId, scope = 'BUYER') {
      const snapshot = await db.user.findUnique({ where: { emailKey: email } });
      const correct = await verifyPassword(password, snapshot?.passwordHash ?? await dummy);
      if (!correct || snapshot?.status !== 'ACTIVE') reject(401);
      return db.$transaction(async tx => {
        await lockEmail(tx, email);
        const user = await tx.user.findUnique({ where: { id: snapshot.id }, include: { profile: true, employee: true } });
        if (user?.status !== 'ACTIVE' || user.passwordHash !== snapshot.passwordHash) reject(401);
        if (scope === 'ADMIN') {
          if (!user.employee?.active) reject(401);
        } else {
          if (!user.profile) reject(401);
          const old = await lockedSession(tx, oldId);
          await mergeGuest(tx, old, user.id);
        }
        const changed = await tx.session.updateMany({ where: { id: oldId, scope, ...active() }, data: { revokedAt: new Date() } });
        if (!changed.count) reject(403);
        return issueSession(tx, security, user.id, scope);
      });
    },
  };
}
