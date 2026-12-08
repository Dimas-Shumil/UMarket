import { z } from 'zod';
import { reject } from '../services/auth.service.js';

const uuid = z.string().uuid();
const role = z.enum(['OWNER', 'MANAGER', 'STAFF']);
const name = z.string().trim().min(1).max(100);
const email = z.string().trim().toLowerCase().max(254).email();
const currentPassword = z.string().min(1).max(128).optional();
const branchIds = z.array(uuid).max(100).refine(ids => new Set(ids).size === ids.length);
const integer = (fallback, max) => z.string().regex(/^[1-9]\d{0,6}$/).transform(Number).pipe(z.number().int().max(max)).optional().transform(n => n ?? fallback);
export const schemas = {
  list: z.strictObject({ q: z.string().trim().max(254).optional(), role: role.optional(), branchId: uuid.optional(), status: z.enum(['ACTIVE','PENDING','DISABLED']).optional(), page: integer(1,100000), limit: integer(20,100) }),
  create: z.strictObject({ firstName: name, lastName: name, email, role, branchIds, currentPassword }),
  update: z.strictObject({ firstName: name.optional(), lastName: name.optional(), role: role.optional(), currentPassword }).refine(d => d.firstName !== undefined || d.lastName !== undefined || d.role !== undefined),
  branches: z.strictObject({ branchIds }),
  action: z.strictObject({ currentPassword }),
  consume: z.strictObject({ id: uuid, secret: z.string().regex(/^[\w-]{43}$/), password: z.string().min(12).max(128) }),
  recovery: z.strictObject({ email }),
};
function parse(schema, value, code = 400) {
  const parsed = schema.safeParse(value); if (!parsed.success) reject(code); return parsed.data;
}
const id = req => parse(uuid, req.params.id, 404);
export function staffController(service) {
  return {
    list: async (req, res) => res.json(await service.list(req.adminSession, parse(schemas.list, req.query))),
    detail: async (req, res) => res.json(await service.detail(req.adminSession, id(req))),
    create: async (req, res) => res.status(201).json(await service.create(req.adminSession, parse(schemas.create, req.body), req.id)),
    update: async (req, res) => res.json(await service.update(req.adminSession, id(req), parse(schemas.update, req.body), req.id)),
    remove: async (req, res) => res.json(await service.remove(req.adminSession, id(req), parse(schemas.action, req.body ?? {}).currentPassword, req.id)),
    branches: async (req, res) => res.json(await service.branches(req.adminSession, id(req), parse(schemas.branches, req.body).branchIds, req.id)),
    action: action => async (req, res) => res.json(await service.action(req.adminSession, id(req), action, parse(schemas.action, req.body ?? {}).currentPassword, req.id)),
    consume: purpose => async (req, res) => {
      if (!await service.consume(parse(schemas.consume, req.body), purpose, req.id)) reject(400);
      res.sendStatus(204);
    },
    recovery: async (req, res) => { await service.recovery(parse(schemas.recovery, req.body).email, req.id); res.status(202).json({ ok: true }); },
  };
}
