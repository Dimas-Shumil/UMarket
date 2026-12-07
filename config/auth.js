import { argon2, randomBytes, createHmac, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(argon2);
const cost = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
export async function hashPassword(password, salt = randomBytes(16)) {
  const hash = await derive('argon2id', { ...cost, nonce: salt, message: Buffer.from(password) });
  return ['$argon2id$v=19$m=19456,t=2,p=1', salt.toString('base64'), hash.toString('base64')].join('$');
}
export function equal(a, b) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export async function verifyPassword(password, stored) {
  const salt = stored.split('$')[4];
  return Boolean(salt && equal(await hashPassword(password, Buffer.from(salt, 'base64')), stored));
}
export function security(key) {
  if (!/^[a-f0-9]{64}$/i.test(key || '')) throw new Error('Требуется AUTH_MASTER_KEY (32 байта в hex).');
  const digest = (purpose, value) => createHmac('sha256', Buffer.from(key, 'hex')).update(purpose + '\0' + value).digest('hex');
  const mailKey = Buffer.from(digest('key', 'outbox-v1'), 'hex');
  return {
    digest,
    seal(message) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', mailKey, iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
      return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
    },
    open(payload) {
      const cipher = createDecipheriv('aes-256-gcm', mailKey, Buffer.from(payload.iv, 'base64'));
      cipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
      return JSON.parse(Buffer.concat([cipher.update(Buffer.from(payload.data, 'base64')), cipher.final()]).toString());
    },
  };
}
