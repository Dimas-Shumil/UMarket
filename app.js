import express from 'express';
import pinoHttp from 'pino-http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLogger, safeErrorType } from './lib/logger.js';
import { createSecurityMiddleware } from './middleware/security.js';
import { createApiRateLimiter } from './middleware/rate-limit.js';
import { createHealthHandler } from './middleware/health.js';
import { createCsrfProtection } from './middleware/csrf.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';

const local = (relative) => fileURLToPath(new URL(relative, import.meta.url));

export function createApp({ env, probe, logger = createLogger(env), rateLimitOptions, healthTimeoutMs, apiRouter }) {
  if (typeof probe !== 'function') throw new TypeError('Database probe is required');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY === 1 ? 1 : false);
  app.use(pinoHttp({ logger,
    genReqId(_req, res) { const id = randomUUID(); res.setHeader('X-Request-Id', id); return id; },
    serializers: {
      req: (req) => ({ id: req.id, method: req.method }),
      res: (res) => ({ statusCode: res.statusCode }),
      err: (err) => ({ type: safeErrorType(err) }),
    },
    customSuccessMessage: () => 'Request completed',
    customErrorMessage: () => 'Request failed',
  }));
  app.use(createSecurityMiddleware(env));
  app.use((_req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
  app.use('/api', createApiRateLimiter(rateLimitOptions));
  app.get('/api/live', (_req, res) => res.set('Cache-Control', 'no-store').json({ ok: true, service: 'jewelry-market' }));
  app.get('/api/health', createHealthHandler({ probe, timeoutMs: healthTimeoutMs }));
  app.use('/api', createCsrfProtection(env));
  app.use('/api', express.json({ limit: '1mb', strict: true }));
  app.use('/api', express.urlencoded({ extended: false, limit: '256kb', parameterLimit: 100 }));
  // Only wired routes are served; placeholders and private directories stay inaccessible.
  if (apiRouter) app.use('/api', apiRouter);
  const staticOptions = { dotfiles: 'deny', index: false, redirect: false };
  app.use('/site/css', express.static(local('./site/css/'), staticOptions));
  app.use('/site/js', express.static(local('./site/js/'), staticOptions));
  app.get(['/', '/index.html'], (_req, res) => res.sendFile(local('./public/index.html')));
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
