import { z } from 'zod';
import { branchCreate, branchPatch, filters, revision } from '../controllers/branches.controller.js';
import { branchDetail, branchList, BranchConflict, changeBranch, publicBranches } from '../services/branch.service.js';
import { reject } from '../services/auth.service.js';
import { requireOwner } from './admin-staff.routes.js';

export function directoryHandler(db) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const query = z.strictObject({ service:z.enum(['pickup','fitting']).optional() }).safeParse(req.query);
    if (!query.success) reject(400);
    try { res.json(await publicBranches(db, query.data.service?.toUpperCase())); }
    catch (error) { req.log.error({ errorType:error.name }, 'Branch directory unavailable'); reject(503); }
  };
}
export function attachBranches(api, db, guard, legacy) {
  api.use('/branches', guard.requireEmployee);
  api.param('branchId', (_req, _res, next, id) => {
    if (!z.uuid().safeParse(id).success) reject(404);
    next();
  });
  api.get('/branches', async (req, res) => {
    if (!Object.keys(req.query).length) return res.json(await legacy.branches(req.employee));
    const query = filters.safeParse(req.query);
    if (!query.success) reject(400);
    res.json(await branchList(db, req.employee, query.data));
  });
  api.get('/branches/:branchId', async (req, res) => {
    res.json(await branchDetail(db, req.employee, req.params.branchId));
  });
  const commands = [
    ['post','/branches','CREATED',branchCreate], ['patch','/branches/:branchId','UPDATED',branchPatch],
    ['post','/branches/:branchId/disable','DISABLED',revision], ['post','/branches/:branchId/activate','ACTIVATED',revision],
    ['delete','/branches/:branchId','DELETED',revision],
  ];
  for (const [method, path, action, schema] of commands) {
    api[method](path, requireOwner, guard.requireCsrf, async (req, res) => {
      const result = schema.safeParse(req.body);
      if (!result.success) return res.status(400).json({ error:{ code:'INVALID_BRANCH', message:'Проверьте поля карточки.',
        fields:result.error.issues.map(i => i.path.join('.')) } });
      try {
        const row = await changeBranch(db, req.adminSession, action, req.params.branchId, result.data, req.id);
        if (!row) return res.sendStatus(204);
        res.status(action === 'CREATED' ? 201 : 200).json(row);
      } catch (error) {
        const message = error instanceof BranchConflict ? error.message :
          ({ P2002:'Код или запись справочника уже используется.', P2003:'У филиала есть связанные записи.' })[error.code];
        if (!message) throw error;
        res.status(409).json({ error:{ code:'BRANCH_CONFLICT', message } });
      }
    });
  }
}
