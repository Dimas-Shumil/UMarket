import { rateLimit } from 'express-rate-limit';

export function createApiRateLimiter({ limit = 120, windowMs = 15 * 60 * 1000,
  identifier = 'api', keyGenerator, skip } = {}) {
  return rateLimit({ windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false,
    identifier, ...(keyGenerator && { keyGenerator }), ...(skip && { skip }),
    handler(req, res) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Слишком много запросов.' }, requestId: req.id });
    },
  });
}
