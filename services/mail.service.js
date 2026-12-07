import nodemailer from 'nodemailer';

export function smtpSettings(env, vars = process.env) {
  const prod = env.NODE_ENV === 'production';
  if (prod && (!vars.SMTP_HOST || !vars.MAIL_FROM)) throw new Error('Требуются SMTP_HOST и MAIL_FROM.');
  if (Boolean(vars.SMTP_USER) !== Boolean(vars.SMTP_PASSWORD)) throw new Error('Проверьте параметры SMTP.');
  const secure = vars.SMTP_SECURE === 'true';
  return { host: vars.SMTP_HOST || '127.0.0.1', port: Number(vars.SMTP_PORT || (prod ? (secure ? 465 : 587) : 1025)),
    secure, requireTLS: prod && !secure, auth: vars.SMTP_USER ? { user: vars.SMTP_USER, pass: vars.SMTP_PASSWORD } : undefined,
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000 };
}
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
    const link = new URL('/reset-password', env.APP_URL);
    if (!verify) link.hash = new URLSearchParams({ id: challenge.id, token: secret }).toString();
    await send({ from, to: address, subject: verify ? 'Подтверждение электронной почты' : 'Восстановление пароля',
      text: verify ? 'Код подтверждения: ' + secret : 'Для смены пароля откройте ссылку: ' + link.href });
  } catch {
    const terminal = job.attempts >= 5;
    await db.outboxMessage.updateMany({ where, data: { status: terminal ? 'FAILED' : 'PENDING', lockedUntil: null,
      ...(terminal ? { payload: {} } : {}), nextAttemptAt: new Date(Date.now() + 5000 * 2 ** job.attempts), lastErrorCode: 'MAIL_DELIVERY' } });
    return;
  }
  await db.outboxMessage.updateMany({ where, data: { status: 'SENT', sentAt: new Date(), lockedUntil: null, payload: {}, lastErrorCode: null } });
}
export function startMailer(db, security, env, logger) {
  const transport = nodemailer.createTransport(smtpSettings(env));
  let running;
  const tick = () => {
    if (!running) running = deliverOne(db, security, message => transport.sendMail(message), env, process.env.MAIL_FROM || 'UMarket <shop@localhost.test>')
      .catch(() => logger.error('Auth mail queue unavailable')).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 1000);
  timer.unref();
  return async () => { clearInterval(timer); await running; transport.close(); };
}
