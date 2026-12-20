import { attachPublicMedia } from './routes/admin-media.routes.js';
import express from 'express';
import { previewCatalog, publicCatalogRoutes } from './routes/public-catalog.routes.js';
import pinoHttp from 'pino-http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createLogger, safeErrorType } from './lib/logger.js';
import { createSecurityMiddleware } from './middleware/security.js';
import { createApiRateLimiter } from './middleware/rate-limit.js';
import { createHealthHandler } from './middleware/health.js';
import { createCsrfProtection } from './middleware/csrf.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import {attachQa404} from './lib/financial-qa-diagnostics.js';
import {attachYooKassaWebhook,webhookPath} from './routes/payments.routes.js';

const local = (relative) => fileURLToPath(new URL(relative, import.meta.url));

export function createApp({ env, probe, logger = createLogger(env), rateLimitOptions, healthTimeoutMs, apiRouter, catalog, admin, paymentWebhook }) {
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
  attachQa404(app,env,logger);
  app.use(createSecurityMiddleware(env));
  app.use((_req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
  if (admin?.readRateLimit) app.use('/api/admin', admin.readRateLimit);
  if(paymentWebhook){
    if(env.NODE_ENV!=='test'||process.env.NODE_ENV!=='test'||process.env.JM_TEST_DB!=='1')throw new Error('Webhook requires isolated QA');
    attachYooKassaWebhook(app,paymentWebhook);
  }else app.post(webhookPath,(_req,res)=>res.set('Cache-Control','no-store').sendStatus(404));
  app.use('/api', createApiRateLimiter({ ...rateLimitOptions, skip: req => Boolean(req.employee) }));
  app.get('/api/live', (_req, res) => res.set('Cache-Control', 'no-store').json({ ok: true, service: 'jewelry-market' }));
  app.get('/api/health', createHealthHandler({ probe, timeoutMs: healthTimeoutMs }));
  app.use('/api', createCsrfProtection(env));
  app.use('/api', express.json({ limit: '1mb', strict: true }));
  app.use('/api', express.urlencoded({ extended: false, limit: '256kb', parameterLimit: 100 }));
  // Only wired routes are served; placeholders and private directories stay inaccessible.
  if (admin) {
    app.use('/api/admin', admin.api);
    app.use('/admin', admin.pages);
    if (admin.media) attachPublicMedia(app, admin.media);
  }
  if (apiRouter) app.use('/api', apiRouter);
  const demo = env.NODE_ENV === 'development' && env.CATALOG_DEMO === true;
  const unavailable = () => { throw new Error('Public catalog source is unavailable'); };
  const source = demo ? previewCatalog(env) : catalog ?? { list: unavailable, detail: unavailable };
  app.use(publicCatalogRoutes(source, local('./public/product.html')));
  if (demo) {
    app.get('/site/js/catalog-mode.js', (_req, res) => res.set('Cache-Control', 'no-store')
      .type('js').send('export const demoCatalog = true;'));
  } else {
    app.get('/site/js/catalog-mode.js', (_req, res) => res.set('Cache-Control', 'no-store')
      .sendFile(local('./site/js/catalog-mode.js')));
  }
  const staticOptions = { dotfiles: 'deny', index: false, redirect: false };
  app.use('/site/css', express.static(local('./site/css/'), staticOptions));
  app.use('/site/js', express.static(local('./site/js/'), staticOptions));
  app.use('/site/images', express.static(local('./site/images/'), staticOptions));
  app.use('/site/fonts', express.static(local('./site/fonts/'), staticOptions));
  app.use('/site/icons', express.static(local('./site/icons/'), staticOptions));
  app.get('/favicon.ico', (_req, res) => res.type('image/x-icon').sendFile(local('./public/favicon.ico')));
  app.get(['/', '/index.html'], (_req, res) => res.sendFile(local('./public/index.html')));
  app.get(['/catalog', '/collections', '/exclusive', '/history', '/gifts'], (_req, res) => res.sendFile(local('./public/catalog.html')));
  app.get('/favorites', (_req, res) => res.sendFile(local('./public/favorites.html')));
  app.get('/checkout', (_req, res) => res.set('Cache-Control', 'no-store').sendFile(local('./public/checkout.html')));
  // Stage 04.3: read-only shell; no sessions, persistence or auth endpoints.
  app.get(['/account', '/account/orders', '/account/orders/:id', '/account/collection', '/account/collection/:id', '/account/fittings', '/account/fittings/:id', '/account/consultations', '/account/consultations/:id', '/account/profile', '/account/addresses', '/account/documents', '/account/notifications', '/account/settings'], (_req, res) => res.set('Cache-Control', 'no-store').sendFile(local('./public/account/index.html')));
  app.get(['/login', '/register', '/forgot-password', '/reset-password', '/verify-contact'], (_req, res) => res.set('Cache-Control', 'no-store').sendFile(local('./public/login.html')));
  // Stage 04.4: read-only informational pages; no public form submissions.
  app.get('/about', (_req, res) => res.sendFile(local('./public/about.html')));
  app.get('/stores', (_req, res) => res.sendFile(local('./public/stores.html')));
  app.get('/contacts', (_req, res) => res.sendFile(local('./public/contacts.html')));
  app.get('/delivery', (_req, res) => res.sendFile(local('./public/delivery.html')));
  app.get('/guarantees-returns', (_req, res) => res.sendFile(local('./public/guarantees-returns.html')));
  app.get('/fitting/:id', (_req,res)=>res.set('Cache-Control','no-store').sendFile(local('./public/fitting.html')));
  app.get('/fitting', (_req, res) => res.sendFile(local('./public/fitting.html')));
  app.get('/installments', (_req, res) => res.sendFile(local('./public/installments.html')));
  app.get('/exchange', (_req, res) => res.sendFile(local('./public/exchange.html')));
  app.get('/privacy-policy', (_req, res) => res.sendFile(local('./public/privacy-policy.html')));
  app.get('/personal-data-consent', (_req, res) => res.sendFile(local('./public/personal-data-consent.html')));
  app.get('/offer', (_req, res) => res.sendFile(local('./public/offer.html')));
  app.get('/marketing-consent', (_req, res) => res.sendFile(local('./public/marketing-consent.html')));
  app.get('/cookies', (_req, res) => res.sendFile(local('./public/cookies.html')));
  app.get('/delivery-terms', (_req, res) => res.redirect(301, '/delivery'));
  app.get('/cart', (_req, res) => res.sendFile(local('./public/cart.html')));
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
