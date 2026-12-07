import { z } from 'zod';
import { moveToFavorites, changeLine, importLegacy, lockedSession, snapshot } from '../services/shopping.service.js';
import { reject } from '../services/auth.service.js';

const key = z.string().min(1).max(512).refine(v => !v.includes('\0'));
const uuid = z.string().uuid();
const phone = z.string().trim().max(24).regex(/^(?:|\+?[\d\s()-]+)$/)
  .refine(v => !v || /\d/.test(v)).transform(v => v.replace(/\D/g,'')).refine(v => !v || /^[78]\d{10}$/.test(v))
  .transform(v => v ? '+7' + v.slice(1) : null);
const fields = z.strictObject({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().max(80).transform(v => v || null),
  phone,
}).partial().refine(value => Object.keys(value).length > 0);
function parse(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) reject(400);
  return parsed.data;
}
export function attachShopping(api, db, csrf) {
  const write = (req, operation) => db.$transaction(async tx => operation(tx, await lockedSession(tx, req.session.id)));
  api.get('/shopping', async (req, res) => {
    const data = await db.$transaction(tx => snapshot(tx, req.session), { isolationLevel: 'RepeatableRead' });
    res.json({ ...data, expiresIn: req.session ? Math.max(1, Math.min(+req.session.expiresAt, +req.session.idleExpiresAt) - Date.now()) : null, csrf: req.session ? csrf(req.session) : null });
  });
  for (const kind of ['favorites','cart']) {
    api.put('/shopping/' + kind, async (req, res) => {
      const field = kind === 'cart' ? 'sku' : 'slug';
      const body = parse(z.strictObject({ [field]: key }), req.body);
      await write(req, (tx, session) => changeLine(tx, session, kind, body[field], false));
      res.sendStatus(204);
    });
    api.delete('/shopping/' + kind + '/:id', async (req, res) => {
      const id = parse(uuid, req.params.id);
      await write(req, (tx, session) => changeLine(tx, session, kind, id, true));
      res.sendStatus(204);
    });
  }
  api.post('/shopping/cart/:id/favorite', async (req, res) => {
    const id = parse(uuid, req.params.id);
    await write(req, (tx, session) => moveToFavorites(tx, session, id));
    res.sendStatus(204);
  });
  api.post('/shopping/import', async (req, res) => {
    const body = parse(z.strictObject({ importId: uuid, favorites: z.array(key).max(500), cart: z.array(key).max(500) }), req.body);
    res.json(await write(req, (tx, session) => importLegacy(tx, session, body)));
  });
  const select = { firstName: true, lastName: true, phone: true, user: { select: { email: true } } };
  for (const method of ['get','patch']) api[method]('/account/profile', async (req, res) => {
    if (!req.session?.userId) reject(401);
    const where = { userId: req.session.userId };
    const row = method === 'get' ? await db.customerProfile.findUnique({ where, select })
      : await write(req, async tx => {
          const data = parse(fields, req.body);
          const profile = await tx.customerProfile.findUnique({ where, select: { firstName: true } });
          if (!profile) reject(404);
          if (!data.firstName && !profile.firstName) reject(400);
          return tx.customerProfile.update({ where, select, data });
        });
    if (!row) reject(404);
    const { user, ...profile } = row;
    res.json({ ...profile, email: user.email });
  });
}
