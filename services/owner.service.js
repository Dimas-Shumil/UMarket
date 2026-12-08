import { z } from 'zod';
import { hashPassword } from '../config/auth.js';

const credentials = z.strictObject({ email: z.string().trim().toLowerCase().max(254).email(), password: z.string().min(12).max(128) });
export function isLocalOwnerDatabase(env) {
  if (env.NODE_ENV !== 'development') return false;
  try {
    const url = new URL(env.DATABASE_URL);
    return ['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && url.pathname === '/jewelry_market' && [...url.searchParams].every(([key, value]) => key === 'schema' && value === 'public');
  } catch { return false; }
}
// Deliberately never promote an existing user or replace an existing owner.
export async function createFirstOwner(db, input) {
  const { email, password } = credentials.parse(input);
  const passwordHash = await hashPassword(password);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('umarket:first-owner', 601))`;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${email}, 0))`;
    if (await tx.employee.count({ where: { role: 'OWNER' } })) return 'EXISTS';
    if (await tx.user.findUnique({ where: { emailKey: email }, select: { id: true } })) return 'EMAIL_EXISTS';
    await tx.user.create({ data: { email, emailKey: email, passwordHash, status: 'ACTIVE',
      employee: { create: { role: 'OWNER', active: true } } } });
    return 'CREATED';
  });
}
