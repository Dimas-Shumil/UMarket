import { z } from 'zod';

const uuid = z.uuid().transform(value => value.toLowerCase());
const normalized = limit => z.string().trim().min(1).max(limit).regex(/^[^\x00-\x1f\x7f]+$/u);
const optionalText = limit => z.string().trim().max(limit).refine(value => !value.includes('\0'))
  .nullable().transform(value => value || null).optional();
const decimal = (whole, scale) => z.string().trim()
  .regex(new RegExp('^\\d{1,' + whole + '}(?:[.,]\\d{1,' + scale + '})?$'))
  .transform(value => value.replace(',', '.').replace(/^0+(?=\d)/, '').replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')).refine(value => Number(value) > 0).nullable().optional();
const condition = z.enum(['NEW', 'USED']);
const status = z.enum(['DRAFT', 'AT_BRANCH', 'INSPECTION', 'ARCHIVED', 'IN_TRANSIT', 'SOLD', 'WRITTEN_OFF']);
const stone = z.strictObject({
  id: uuid.optional(),
  kind: normalized(100),
  quantity: z.number().int().min(1).max(10000),
  carats: decimal(6, 4),
  cut: optionalText(100),
  color: optionalText(100),
  clarity: optionalText(100),
  notes: optionalText(1000)
});
const fields = {
  sku: normalized(120).transform(value => value.toUpperCase()).pipe(z.string().max(120)),
  uin: normalized(100).nullable().optional(),
  condition,
  manufacturerSku: optionalText(120),
  metal: optionalText(100),
  color: optionalText(100),
  fineness: z.number().int().min(1).max(1000).nullable().optional(),
  weightGrams: decimal(9, 3),
  sizeValue: decimal(7, 3),
  sizeUnit: z.enum(['мм', 'см', 'размер']).nullable().optional(),
  conditionDescription: optionalText(4000),
  defects: optionalText(4000),
  completeness: optionalText(2000),
  stones: z.array(stone).max(50).refine(rows => {
    const ids = rows.flatMap(row => row.id ? [row.id] : []);
    return new Set(ids).size === ids.length;
  }).optional()
};
const operation = { operationId: uuid };
const version = { ...operation, version: z.number().int().positive().max(2147483646) };
const reason = normalized(300);
export const createItem = z.strictObject({ ...fields, ...operation, id: uuid, productId: uuid, branchId: uuid });
export const patchItem = z.strictObject({ ...z.object(fields).partial().shape, ...version });
export const priceItem = z.strictObject({
  ...version, reason, priceKopecks: z.string().regex(/^[1-9]\d{0,15}$/)
    .refine(value => BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER))
});
export const itemRevision = z.strictObject(version);
export const itemReason = z.strictObject({ ...version, reason });
const page = (max, initial) => z.string().regex(/^\d{1,6}$/).transform(Number)
  .pipe(z.number().int().min(1).max(max)).optional().transform(value => value ?? initial);
export const itemFilters = z.strictObject({
  q: z.string().trim().max(200).refine(value => !value.includes('\0')).optional(),
  branchId: uuid.optional(), productId: uuid.optional(), condition: condition.optional(), status: status.optional(),
  page: page(100000, 1), limit: page(100, 25)
});
export const modelFilters = z.strictObject({ q: itemFilters.shape.q, id: uuid.optional() });
export const historyFilters = z.strictObject({ page: page(100000, 1), limit: page(100, 25) });
