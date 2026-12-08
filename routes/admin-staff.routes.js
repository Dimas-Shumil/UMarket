import { staffService } from '../services/admin-staff.service.js';
import { staffController } from '../controllers/admin-staff.controller.js';
import { reject } from '../services/auth.service.js';

export const requireOwner = (req, _res, next) => { if (req.employee?.role !== 'OWNER') reject(403); next(); };
export function attachStaff(api, db, security, guard, limit) {
  const controller = staffController(staffService(db, security));
  api.use('/employees', guard.requireEmployee, requireOwner);
  const mutation = [guard.requireCsrf, limit({ limit: 60, keyGenerator: req => req.adminSession.userId })];
  api.get('/employees', controller.list);
  api.post('/employees', ...mutation, controller.create);
  api.get('/employees/:id', controller.detail);
  api.patch('/employees/:id', ...mutation, controller.update);
  api.delete('/employees/:id', ...mutation, controller.remove);
  api.put('/employees/:id/branches', ...mutation, controller.branches);
  for (const action of ['disable','activate','invite','reset-password','revoke-sessions']) api.post('/employees/:id/' + action, ...mutation, controller.action(action));
  const byIp = limit({ limit: 30 });
  api.post('/auth/accept-invitation', byIp, guard.requireCsrf, controller.consume('STAFF_INVITATION'));
  api.post('/auth/reset-password', byIp, guard.requireCsrf, controller.consume('STAFF_RESET_PASSWORD'));
  api.post('/auth/forgot-password', byIp, guard.requireCsrf,
    limit({ limit: 5, keyGenerator: req => security.digest('staff-recovery-limit', String(req.body?.email || '').trim().toLowerCase().slice(0,254)) }), controller.recovery);
}
