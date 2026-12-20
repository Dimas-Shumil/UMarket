import {attachFinancial} from './admin-financial.routes.js';
import {assignmentOptions} from '../services/request-admin-policy.js';
import {uuid as requestUuid,parse as parseRequest} from './admin-reservations.routes.js';
import {attachAdminFittings} from './admin-fittings.routes.js';
import {attachAdminConsultations} from './admin-consultations.routes.js';
import { attachAdminOrders } from './admin-orders.routes.js';
import { attachTransfers } from './admin-transfers.routes.js';
import { attachSales } from './admin-sales.routes.js';
import { attachTradeSettings } from './admin-settings.routes.js';
import { attachReservations } from './admin-reservations.routes.js';
import { attachItems } from './admin-items.routes.js';
import { attachMedia } from './admin-media.routes.js';
import { attachCatalog } from './admin-catalog.routes.js';
import { attachBranches } from './branches.routes.js';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createApiRateLimiter } from '../middleware/rate-limit.js';
import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { adminAuth } from '../middleware/admin-auth.js';
import { adminService } from '../services/admin.service.js';
import { authService, reject } from '../services/auth.service.js';
import { active } from '../services/account-session.service.js';
import { attachStaff } from './admin-staff.routes.js';

const loginInput = z.strictObject({ email: z.string().trim().toLowerCase().max(254).email(), password: z.string().min(1).max(128) });
const file = name => fileURLToPath(new URL('../admin-pages/' + name + '.html', import.meta.url));
const sections = [
  { path: '/', page: 'dashboard', label: 'Обзор' },
  { path: '/branches', page: 'branches', label: 'Филиалы' },
  { path: '/employees', page: 'employees', label: 'Сотрудники', ownerOnly: true },
  { path: '/categories', page: 'categories', label: 'Категории', ownerOnly: true },
  { path: '/collections', page: 'collections', label: 'Коллекции', ownerOnly: true },
  { path: '/products', page: 'products', label: 'Изделия', ownerOnly: true },
  { path: '/inventory', page: 'inventory', label: 'Товарный учёт' },
  { path: '/orders', page: 'orders', label: 'Заказы' },
  { path: '/fittings', page: 'fittings', label: 'Примерки' },
  { path: '/consultations', page: 'consultations', label: 'Консультации' },
  { path: '/reservations', page: 'reservations', label: 'Резервы' },
  { path: '/transfers', page: 'transfers', label: 'Перемещения' },
  { path: '/sales', page: 'sales', label: 'Продажи' },
  { path: '/finances', page: 'finances', label: 'Финансы', financeOnly: true },
  { path: '/settings', page: 'settings', label: 'Настройки', ownerOnly: true },
];

function navigation(activePath, isOwner, role) {
  return sections.filter(section => (isOwner || !section.ownerOnly) && (!section.financeOnly || role !== 'STAFF')).map(({ path, label }) => {
    const href = path === '/' ? '/admin' : '/admin' + path;
    const current = path === activePath ? ' aria-current="page"' : '';
    return `<a href="${href}"${current}>${label}</a>`;
  }).join('\n      ');
}

function adminReadRateLimiter(guard) {
  const reads = express.Router();
  const ipLimit = createApiRateLimiter({ limit: 1200, identifier: 'admin-read-ip' });
  const employeeLimit = createApiRateLimiter({
    limit: 600, identifier: 'admin-read', keyGenerator: req => req.employee.id,
  });
  reads.use((req, _res, next) => {
    if (req.method !== 'GET' || !guard.hasSessionCookie(req)) return next('router');
    next();
  });
  reads.use(ipLimit, guard.load, async (req, _res, next) => {
    if (await guard.employee(req)) return next();
    next('router');
  }, employeeLimit);
  return reads;
}

export function adminRoutes(db, security, env) {
  const api = express.Router(), pages = express.Router();
  const guard = adminAuth(db, security, env), auth = authService(db, security), service = adminService(db);
  const limit = options => rateLimit({ windowMs: 15 * 60_000, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ ok: false }), ...options });
  api.use(guard.load);
  api.get('/auth/context', guard.context);
  api.post('/auth/login', limit({ limit: 50 }), guard.requireCsrf,
    limit({ limit: 12, keyGenerator: req => security.digest('admin-limit', String(req.body?.email || '').trim().toLowerCase().slice(0,254)) }),
    async (req, res) => {
      const result = loginInput.safeParse(req.body);
      if (!result.success) reject(400);
      const { email, password } = result.data;
      guard.save(res, await auth.login(email, password, req.adminSession.id, 'ADMIN'));
      res.sendStatus(204);
    });
  api.post('/auth/logout', guard.requireCsrf, async (req, res) => {
    if (!req.adminSession.userId) reject(401);
    await db.session.updateMany({ where: { id: req.adminSession.id, scope: 'ADMIN', ...active() }, data: { revokedAt: new Date() } });
    guard.clear(res);
    res.sendStatus(204);
  });
  api.get('/me', guard.requireEmployee, (req, res) => res.json(service.me(req.employee)));
  attachBranches(api, db, guard, service);
  attachStaff(api, db, security, guard, limit);
  attachCatalog(api, db, guard);
  const media = env.NODE_ENV === 'test' && !env.UPLOADS_DIR ? null : attachMedia(api, db, guard, env);
  attachItems(api, db, guard, media);
  attachReservations(api, db, guard, security);
  attachTransfers(api,db,guard,media,security);
  attachSales(api, db, guard, security);
  attachFinancial(api,db,guard,env);
  attachAdminOrders(api,db,guard,security,env);
  attachTradeSettings(api, db, guard);
  api.get('/request-assignees',guard.requireEmployee,async(req,res)=>res.json(await assignmentOptions(db,req.employee,parseRequest(requestUuid,req.query.branchId))));
  attachAdminFittings(api,db,guard,security,env);
  attachAdminConsultations(api,db,guard,security);
  const sectionPage = ({ path, page, ownerOnly, financeOnly }) => async (req, res) => {
    const employee = await guard.employee(req);
    if (!employee) { guard.clear(res); return res.redirect('/admin/login'); }
    const isOwner = employee.role === 'OWNER';
    if (ownerOnly && !isOwner || financeOnly && employee.role==='STAFF') reject(403);
    if (req.params.catalogId && !z.uuid().safeParse(req.params.catalogId).success) reject(404);

    const html = await readFile(file(page), 'utf8');
    res.type('html').send(html.replace('<!-- admin-links -->', navigation(path, isOwner, employee.role)));
  };
  for (const section of sections) pages.get(section.path, guard.load, sectionPage(section));
  pages.get('/orders/:catalogId',guard.load,sectionPage({path:'/orders',page:'order'}));
  const productEditor = sectionPage({ path: '/products', page: 'product-edit', ownerOnly: true });
  pages.get('/products/new', guard.load, productEditor);
  pages.get('/products/:catalogId/edit', guard.load, productEditor);
  for (const page of ['accept-invitation','reset-password','forgot-password']) pages.get('/' + page, guard.load, (_req, res) => res.sendFile(file(page)));
  pages.get('/login', guard.load, async (req, res) => {
    if (await guard.employee(req)) return res.redirect('/admin');
    res.sendFile(file('login'));
  });
  return { api, pages, media, readRateLimit: adminReadRateLimiter(guard) };
}
