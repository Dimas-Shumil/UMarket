import { equal } from '../config/auth.js';
import { issueSession, readSession } from '../services/account-session.service.js';
import { reject } from '../services/auth.service.js';
import { currentEmployee } from '../services/admin.service.js';

export function adminAuth(db, security, env) {
  const production = env.NODE_ENV === 'production';
  const name = production ? '__Host-um_admin_session' : 'um_admin_session';
  const cookie = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' };
  const csrf = session => security.digest('csrf', session.tokenDigest);
  const save = (res, issued) => res.cookie(name, issued.token, { ...cookie, maxAge: issued.session.userId ? 8 * 3600_000 : 30 * 60_000 });
  const clear = res => res.clearCookie(name, cookie);
  const sessionToken = req => {
    const entry = (req.get('cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith(name + '='));
    return entry?.slice(name.length + 1);
  };
  const hasSessionCookie = req => /^[\w-]{43}$/.test(sessionToken(req) || '');
  const load = async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.adminSession === undefined) req.adminSession = await readSession(db, security, sessionToken(req), 'ADMIN');
    next();
  };
  const requireCsrf = (req, _res, next) => {
    if (!req.adminSession || !equal(req.get('x-csrf-token') || '', csrf(req.adminSession))) reject(403);
    next();
  };
  const employee = async req => {
    if (req.employee === undefined) req.employee = await currentEmployee(db, req.adminSession);
    return req.employee;
  };
  const requireEmployee = async (req, res, next) => {
    req.employee = await employee(req);
    if (!req.employee) { clear(res); reject(401); }
    next();
  };
  const context = async (req, res) => {
    const staff = await employee(req);
    if (!req.adminSession || (req.adminSession.userId && !staff)) {
      const issued = await issueSession(db, security, null, 'ADMIN');
      req.adminSession = issued.session;
      save(res, issued);
    }
    res.json({ csrf: csrf(req.adminSession), authenticated: Boolean(staff) });
  };
  return { load, hasSessionCookie, requireCsrf, requireEmployee, employee, context, save, clear };
}
