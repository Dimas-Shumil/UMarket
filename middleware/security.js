import helmet from 'helmet';

export function createSecurityMiddleware(env) {
  const production = env.NODE_ENV === 'production';
  const secure = helmet({
    contentSecurityPolicy: { useDefaults: true, directives: {
      defaultSrc: ["'self'"], baseUri: ["'self'"], objectSrc: ["'none'"],
      frameSrc: ["'none'"], frameAncestors: ["'none'"], scriptSrc: ["'self'"],
      scriptSrcAttr: ["'none'"], styleSrc: ["'self'"], imgSrc: ["'self'"],
      fontSrc: ["'self'"], connectSrc: ["'self'"], formAction: ["'self'"],
      workerSrc: ["'self'"], manifestSrc: ["'self'"],
      upgradeInsecureRequests: production ? [] : null,
    } },
    strictTransportSecurity: production ? { maxAge: 31536000, includeSubDomains: false } : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xFrameOptions: { action: 'deny' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });
  return (req, res, next) => secure(req, res, (error) => {
    if (error) return next(error);
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.path.startsWith('/admin/')) res.setHeader('Content-Security-Policy', res.getHeader('Content-Security-Policy').replace("img-src 'self'", "img-src 'self' blob:"));
    next();
  });
}
