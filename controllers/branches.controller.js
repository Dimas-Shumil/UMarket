import { z } from 'zod';

const label = max => z.string().trim().min(1).max(max);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const interval = z.strictObject({ weekday: z.int().min(1).max(7), opensAt: time, closesAt: time });
const hours = z.array(interval).max(84).refine(rows => {
  const sorted = rows.toSorted((a, b) => a.weekday - b.weekday || a.opensAt.localeCompare(b.opensAt));
  return sorted.every((row, i) => row.opensAt < row.closesAt &&
    (!i || row.weekday !== sorted[i-1].weekday || row.opensAt >= sorted[i-1].closesAt));
}, 'Проверьте начало, конец и пересечения интервалов графика.');
const phone = z.strictObject({ kind: z.literal('phone'), value: z.string().trim().regex(/^\+?[\d ()-]{5,32}$/).refine(s => /^\d{5,15}$/.test(s.replace(/\D/g,''))) });
const email = z.strictObject({ kind: z.literal('email'), value: z.email().max(254) });
const fields = {
  code: label(80).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/), name: label(160), city: label(120), address: label(300),
  timezone: label(80).refine(s => { try { new Intl.DateTimeFormat('ru', { timeZone: s }); return true; } catch { return false; } }),
  sortOrder: z.int().min(0).max(2147483647), description: z.string().trim().max(2000).nullable(),
  latitude: z.number().min(-90).max(90).nullable(), longitude: z.number().min(-180).max(180).nullable(),
  hours, contacts: z.array(z.discriminatedUnion('kind', [phone,email])).max(24)
    .refine(rows => new Set(rows.map(r => r.kind + ':' + r.value)).size === rows.length),
  services: z.array(z.enum(['PICKUP','FITTING'])).max(2).refine(rows => new Set(rows).size === rows.length),
};
const coords = o => (o.latitude === undefined) === (o.longitude === undefined) && (o.latitude === null) === (o.longitude === null);
export const revision = z.strictObject({ version: z.int().positive() });
export const branchCreate = z.strictObject(fields).partial({ description:true, sortOrder:true, latitude:true, longitude:true, contacts:true, hours:true, services:true }).refine(coords);
export const branchPatch = z.strictObject(fields).partial().extend(revision.shape).refine(coords).refine(o => Object.keys(o).length > 1);
export const filters = z.strictObject({
  q: z.string().trim().max(160).default(''), status: z.enum(['active','inactive','all']).default('active'),
  page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(100).default(30),
});
