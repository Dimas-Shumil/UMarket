import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, security } from '../config/auth.js';
import { smtpSettings } from '../services/mail.service.js';

test('Argon2id verifies the password with a per-password salt', async () => {
  const pass = 'Пароль для проверки';
  const stored = await hashPassword(pass);
  assert.match(stored, /^\$argon2id\$/);
  assert.notEqual(stored, await hashPassword(pass));
  assert.equal(await verifyPassword(pass, stored), true);
  assert.equal(await verifyPassword(pass + '!', stored), false);
});
test('outbox payload is authenticated and SMTP requires TLS in production', () => {
  const crypt = security('ab'.repeat(32)), payload = crypt.seal({ secret: '123456' });
  assert.equal(crypt.open(payload).secret, '123456');
  assert.throws(() => security('cd'.repeat(32)).open(payload));
  assert.throws(() => security(''));
  assert.equal(smtpSettings({ NODE_ENV:'production' },{ SMTP_HOST:'smtp.example',SMTP_PORT:'587',SMTP_SECURE:'false',SMTP_USER:'mail@example.test',SMTP_PASS:'test-only' }).requireTLS,true);
});
