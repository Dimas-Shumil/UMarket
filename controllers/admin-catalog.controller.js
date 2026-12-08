import { z } from 'zod';
export const slugSchema = z.string().trim().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const uuid = z.uuid();
const version = z.number().int().min(1).max(2147483646);
const name = z.string().trim().min(1).max(200);
const nullable = max => z.string().trim().max(max).transform(v => v || null).nullable();
const common = { name, description: nullable(10000) };
const directory = { ...common, sortOrder: z.number().int().min(0).max(1000000) };
const product = { ...common, manufacturer: nullable(200), categoryId: uuid,
  collectionIds: z.array(uuid).max(200).refine(a => new Set(a).size === a.length) };
export const schemas = kind => {
  const fields = kind === 'product' ? product : directory;
  return { create: z.strictObject({ ...fields, id: uuid, slug: slugSchema.optional() }),
    patch: z.strictObject({ ...fields, version }), revision: z.strictObject({ version }) };
};
export const filters = z.strictObject({ q:z.string().trim().max(200).optional(),
  status:z.enum(['DRAFT','PUBLISHED','ARCHIVED']).optional(), page:z.coerce.number().int().min(1).max(100000).default(1),
  limit:z.coerce.number().int().min(1).max(100).default(30), categoryId:uuid.optional(), collectionId:uuid.optional(),
  stock:z.enum(['available','empty']).optional() });
