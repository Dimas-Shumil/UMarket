import test from 'node:test';
import assert from 'node:assert/strict';
import { mailSettings, smtpSettings } from '../config/mail.js';

const dev = { NODE_ENV: 'development' }, prod = { NODE_ENV: 'production' };
const vars = { SMTP_HOST: 'smtp.example.test', SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'sender@example.test', SMTP_PASS: 'test-only', TO_EMAIL: 'office@example.test' };
test('ShumDev SMTP: standard names, sender and notification address', () => {
  const settings = mailSettings(prod, vars);
  assert.deepEqual(settings.transportOptions.auth, { user: vars.SMTP_USER, pass: vars.SMTP_PASS });
  assert.deepEqual(settings.from, { name: 'Ювелирный Маркет', address: vars.SMTP_USER });
  assert.equal(settings.toEmail, vars.TO_EMAIL);
  assert.equal(settings.transportOptions.secure, true);
  assert.equal(settings.transportOptions.port, 465);
  assert.equal(settings.transportOptions.host, vars.SMTP_HOST);
  assert.equal(settings.transportOptions.requireTLS, false);
});
test('SMTP: reject incomplete credentials without exposing secrets', () => {
  assert.throws(() => smtpSettings(dev, { SMTP_USER: vars.SMTP_USER }), /SMTP_PASS/);
  assert.throws(() => smtpSettings(dev, { SMTP_PASS: vars.SMTP_PASS }), /SMTP_USER/);
  assert.throws(() => smtpSettings(dev, { SMTP_USER: vars.SMTP_USER, SMTP_PASSWORD: vars.SMTP_PASS }), /SMTP_PASS/);
  assert.throws(() => smtpSettings(prod, {}), /SMTP_HOST/);
});
test('SMTP: implicit TLS, mandatory STARTTLS for authenticated mail, local defaults', () => {
  assert.equal(smtpSettings(prod, { ...vars, SMTP_PORT: '587', SMTP_SECURE: 'false' }).requireTLS, true);
  assert.equal(smtpSettings(dev, { ...vars, SMTP_PORT: '587', SMTP_SECURE: 'false' }).requireTLS, true);
  assert.equal(smtpSettings(dev, { ...vars, SMTP_SECURE: undefined }).secure, true);
  const local = mailSettings(dev, {});
  assert.equal(local.transportOptions.host, '127.0.0.1');
  assert.equal(local.transportOptions.port, 1025);
  assert.equal(local.transportOptions.secure, false);
  assert.equal(local.transportOptions.auth, undefined);
  assert.equal(local.toEmail, null);
});
test('SMTP: invalid settings are rejected', () => {
  for (const bad of [{ SMTP_PORT: 'abc' }, { SMTP_PORT: '65536' }, { SMTP_PORT: '0' }, { SMTP_PORT: '1e3' }, { SMTP_SECURE: 'yes' }, { TO_EMAIL: 'bad' }, { TO_EMAIL: 'a@example.test,b@example.test' }]) {
    assert.throws(() => smtpSettings(dev, { ...vars, ...bad }));
  }
});
