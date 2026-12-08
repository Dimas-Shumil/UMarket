import nodemailer from 'nodemailer';

import { mailSettings, smtpSettings } from '../config/mail.js';
export { smtpSettings };

export async function deliverOne(db, security, send, env, from) {
  const [job] = await db.$queryRaw`UPDATE "OutboxMessage" SET status='PROCESSING', attempts=attempts+1,
    "lockedUntil"=now()+interval '2 minutes' WHERE id=(SELECT id FROM "OutboxMessage"
    WHERE kind='AUTH_EMAIL' AND ((status='PENDING' AND "nextAttemptAt"<=now()) OR
    (status='PROCESSING' AND "lockedUntil"<now())) ORDER BY "nextAttemptAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  if (!job) return;
  const where = { id: job.id, status: 'PROCESSING', attempts: job.attempts };
  const challenge = await db.authChallenge.findUnique({ where: { id: job.operationId } });
  if (!challenge || challenge.consumedAt || +challenge.expiresAt <= Date.now() || challenge.attempts >= 5) {
    await db.outboxMessage.updateMany({ where, data: { status: 'FAILED', lockedUntil: null, payload: {}, lastErrorCode: 'OBSOLETE' } });
    return;
  }
  try {
    const { address, secret } = security.open(job.payload);
    const verify = challenge.purpose === 'VERIFY_EMAIL';
    const invite = challenge.purpose === 'STAFF_INVITATION';
    const staffReset = challenge.purpose === 'STAFF_RESET_PASSWORD';
    const link = new URL(invite ? '/admin/accept-invitation' : staffReset ? '/admin/reset-password' : '/reset-password', env.APP_URL);
    if (!verify) link.hash = new URLSearchParams({ id: challenge.id, token: secret }).toString();
    await send({ from, to: address, subject: verify ? 'Подтверждение электронной почты' : invite ? 'Приглашение в рабочий кабинет' : staffReset ? 'Восстановление рабочего доступа' : 'Восстановление пароля',
      text: verify ? 'Код подтверждения: ' + secret : (invite ? 'Для установки рабочего пароля (24 часа) откройте ссылку: ' : 'Для смены пароля (30 минут) откройте ссылку: ') + link.href });
  } catch {
    const terminal = job.attempts >= 5;
    await db.outboxMessage.updateMany({ where, data: { status: terminal ? 'FAILED' : 'PENDING', lockedUntil: null,
      ...(terminal ? { payload: {} } : {}), nextAttemptAt: new Date(Date.now() + 5000 * 2 ** job.attempts), lastErrorCode: 'MAIL_DELIVERY' } });
    return;
  }
  await db.outboxMessage.updateMany({ where, data: { status: 'SENT', sentAt: new Date(), lockedUntil: null, payload: {}, lastErrorCode: null } });
}
export function startMailer(db, security, env, logger) {
  const { transportOptions, from } = mailSettings(env);
  const transport = nodemailer.createTransport(transportOptions);
  let running;
  const tick = () => {
    if (!running) running = deliverOne(db, security, message => transport.sendMail(message), env, from)
      .catch(() => logger.error('Auth mail queue unavailable')).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  return async () => { clearInterval(timer); await running; transport.close(); };
}
