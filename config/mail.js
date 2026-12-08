// ShumDev SMTP standard. Authentication messages always use their own recipient.
export function mailSettings(env, vars = process.env) {
  const prod = env.NODE_ENV === 'production';
  const host = vars.SMTP_HOST?.trim();
  const user = vars.SMTP_USER?.trim();
  const pass = vars.SMTP_PASS;
  const toEmail = vars.TO_EMAIL?.trim() || null;
  if (Boolean(user) !== Boolean(pass)) throw new Error('Проверьте SMTP_USER и SMTP_PASS: оба должны быть заполнены или оба отсутствовать.');
  if (prod && (!host || !user)) throw new Error('В production требуются SMTP_HOST, SMTP_USER и SMTP_PASS.');
  const rawSecure = vars.SMTP_SECURE?.trim();
  if (rawSecure && !['true', 'false'].includes(rawSecure)) throw new Error('SMTP_SECURE: допустимо true или false.');
  const rawPort = vars.SMTP_PORT?.trim();
  const port = Number(rawPort || (prod || user ? (rawSecure === 'false' ? 587 : 465) : (rawSecure === 'true' ? 465 : 1025)));
  if ((rawPort && !/^\d+$/.test(rawPort)) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT: недопустимый порт.');
  const secure = rawSecure ? rawSecure === 'true' : port === 465;
  // Use one plain mailbox for the authenticated sender and future service notifications.
  const mailbox = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;
  if (user && !mailbox.test(user)) throw new Error('SMTP_USER: требуется email отправителя.');
  if (toEmail && !mailbox.test(toEmail)) throw new Error('TO_EMAIL: требуется email получателя.');
  return {
    transportOptions: { host: host || '127.0.0.1', port, secure,
      requireTLS: !secure && (prod || Boolean(user)),
      auth: user ? { user, pass } : undefined,
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000 },
    from: { name: 'Ювелирный Маркет', address: user || 'shop@localhost.test' },
    // Reserved for business notifications, not invitations/password reset/verification.
    toEmail,
  };
}

export function smtpSettings(env, vars = process.env) {
  return mailSettings(env, vars).transportOptions;
}
