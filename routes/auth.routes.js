import {attachCommerce} from './commerce.routes.js';
import {attachAccount} from './account.routes.js';
import {attachFittings} from './fittings.routes.js';
import {attachConsultations} from './consultation.routes.js';
import { attachCheckout } from './checkout.routes.js';
import { attachOrders } from './orders.routes.js';
import { directoryHandler } from './branches.routes.js';
import { attachShopping } from './shopping.routes.js';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { equal } from '../config/auth.js';
import { active, day, issueSession, readSession } from '../services/account-session.service.js';
import { authService, published, reject } from '../services/auth.service.js';

const email = z.string().trim().toLowerCase().max(254).email();
const password = z.string().min(12).max(128);
const id = z.string().uuid();
const input = (shape, req) => {
  const result = z.strictObject(shape).safeParse(req.body);
  if (!result.success) reject(400);
  return result.data;
};
export function authRouter(db, security, env) {
  const api = express.Router(), auth = authService(db, security);
  api.get('/branches', directoryHandler(db));
  attachCommerce(api,env);
  const production = env.NODE_ENV === 'production';
  const name = production ? '__Host-um_session' : 'um_session';
  const cookie = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' };
  const save = (res, issued) => res.cookie(name, issued.token, { ...cookie, maxAge: issued.session.userId ? 30 * day : day });
  const csrf = session => security.digest('csrf', session.tokenDigest);
  const requireUser = req => { if (!req.session?.userId) reject(401); };
  api.use(['/auth','/shopping','/account','/checkout','/orders','/fittings','/consultations'], async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const entry = (req.get('cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith(name + '='));
    req.session = await readSession(db, security, entry?.slice(name.length + 1));
    if (req.method !== 'GET' && (!req.session || !equal(req.get('x-csrf-token') || '', csrf(req.session)))) reject(403);
    next();
  });
  api.get('/auth/context', async (req, res) => {
    if (!req.session) {
      const issued = await issueSession(db, security);
      req.session = issued.session;
      save(res, issued);
    }
    res.json({ owner: security.digest('shopping-owner', req.session.userId || req.session.id), csrf: csrf(req.session), email: req.session.user?.email ?? null });
  });
  api.get('/auth/consent', async (_req, res) => {
    const version = await db.legalVersion.findFirst({ where: published, select: { id: true, revision: true, content: true } });
    if (!version) reject(503);
    res.json(version);
  });
  const limit = options => rateLimit({ windowMs: 15 * 60_000, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ ok: false }), ...options });
  api.use(['/auth/login','/auth/register','/auth/resend','/auth/forgot-password','/auth/verify-contact','/auth/reset-password'],
    limit({ limit: 50 }));
  const byEmail = limit({ limit: 12, keyGenerator: req => security.digest('limit', String(req.body?.email || '').trim().toLowerCase().slice(0,254)) });
  api.post('/auth/register', byEmail, async (req, res) => {
    await auth.register(input({ email, password, versionId: id, consent: z.literal(true) }, req), req.session.id);
    res.sendStatus(202);
  });
  for (const [path, purpose] of [['resend','VERIFY_EMAIL'], ['forgot-password','RESET_PASSWORD']]) {
    api.post('/auth/' + path, byEmail, async (req, res) => {
      await auth.request(input({ email }, req).email, purpose, req.session.id);
      res.sendStatus(202);
    });
  }
  api.post('/auth/verify-contact', async (req, res) => {
    const data = input({ email, code: z.string().regex(/^\d{6}$/) }, req);
    if (!await auth.consume({ email: data.email, secret: data.code }, req.session.id)) reject(400);
    res.sendStatus(204);
  });
  api.post('/auth/reset-password', async (req, res) => {
    const data = input({ id, secret: z.string().regex(/^[\w-]{43}$/), password }, req);
    if (!await auth.consume(data)) reject(400);
    res.sendStatus(204);
  });
  api.post('/auth/login', byEmail, async (req, res) => {
    const data = input({ email, password: z.string().min(1).max(128) }, req);
    save(res, await auth.login(data.email, data.password, req.session.id));
    res.sendStatus(204);
  });
  api.get('/auth/sessions', async (req, res) => {
    requireUser(req);
    const rows = await db.session.findMany({ where: { userId: req.session.userId, scope: 'BUYER', ...active() },
      select: { id: true, createdAt: true, lastSeenAt: true }, orderBy: { lastSeenAt: 'desc' } });
    res.json(rows.map(row => ({ ...row, current: row.id === req.session.id })));
  });
  async function revoke(req, res, sessionId) {
    requireUser(req);
    const result = await db.session.updateMany({ where: { id: sessionId, userId: req.session.userId, scope: 'BUYER', ...active() }, data: { revokedAt: new Date() } });
    if (!result.count) reject(404);
    if (req.session.id === sessionId) res.clearCookie(name, cookie);
    res.sendStatus(204);
  }
  api.delete('/auth/sessions/:id', async (req, res) => {
    if (!id.safeParse(req.params.id).success) reject(404);
    await revoke(req, res, req.params.id);
  });
  api.post('/auth/logout', async (req, res) => { requireUser(req); await revoke(req, res, req.session.id); });
  api.post('/auth/change-password',limit({limit:10}),async(req,res)=>{requireUser(req);const data=input({currentPassword:z.string().min(1).max(128),password},req);save(res,await auth.changePassword(req.session,data.currentPassword,data.password));res.sendStatus(204);});
  api.post('/auth/sessions/revoke-others',async(req,res)=>{requireUser(req);await auth.revokeOthers(req.session);res.sendStatus(204);});
  attachAccount(api,db,security,env);
  attachShopping(api, db, csrf);
  attachCheckout(api,db,security,env);
  attachOrders(api,db,security,env);
  attachFittings(api,db,security,env);
  attachConsultations(api,db,security,env);
  return api;
}
