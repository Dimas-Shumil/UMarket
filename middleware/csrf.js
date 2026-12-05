// Baseline origin guard. Session-bound CSRF tokens will be added at stage 05.
export function createCsrfProtection(env) {
  const allowed = new Set([new URL(env.APP_URL).origin]);
  if (env.NODE_ENV === 'development') {
    allowed.add(`http://localhost:${env.PORT}`);
    allowed.add(`http://127.0.0.1:${env.PORT}`);
  }
  return (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const deny = () => next(Object.assign(new Error('Origin rejected'), { status: 403 }));
    if (req.get('sec-fetch-site') === 'cross-site') return deny();
    const origin = req.get('origin');
    const referer = req.get('referer');
    try {
      if (origin) return allowed.has(origin) ? next() : deny();
      if (referer) return allowed.has(new URL(referer).origin) ? next() : deny();
    } catch { return deny(); }
    return req.get('sec-fetch-site') === 'same-origin' ? next() : deny();
  };
}
