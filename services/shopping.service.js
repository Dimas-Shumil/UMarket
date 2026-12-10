import { activeReservation } from './reservation-policy.js';
import { active } from './account-session.service.js';
import { transferSelection } from './transfer-policy.js';
import { productSelect, itemSelect, publicStock, project, branchDto, representative, publishedProduct } from './catalog.service.js';

function deny(status) { throw Object.assign(new Error('Shopping request rejected'), { status }); }
export async function lockedSession(tx, id) {
  await tx.$queryRaw`SELECT id FROM "Session" WHERE id = ${id}::uuid FOR UPDATE`;
  const session = await tx.session.findFirst({ where: { id, scope: 'BUYER', ...active() } });
  if (!session || (session.userId && !await tx.user.findFirst({where:{id:session.userId,status:'ACTIVE'},select:{id:true}}))) deny(403);
  return session;
}

export async function owner(tx, session, lock) {
  if (!session.userId) return { guestSessionId: session.id };
  if (lock) await tx.$queryRaw`SELECT id FROM "CustomerProfile" WHERE "userId" = ${session.userId}::uuid FOR UPDATE`;
  const profile = await tx.customerProfile.findUnique({ where: { userId: session.userId }, select: { id: true } });
  if (!profile) deny(403);
  return { customerId: profile.id };
}

async function ensureList(tx, where) {
  return tx.shoppingList.upsert({ where, create: where, update: {} });
}

export async function mergeGuest(tx, session, userId) {
  if (session.userId) return;
  const guest = await tx.shoppingList.findUnique({ where: { guestSessionId: session.id } });
  if (!guest || guest.mergedAt) return;
  const target = await ensureList(tx, await owner(tx, { userId }, true));
  for (const [model, field] of [['favorite','productId'], ['cartLine','itemId']]) {
    const rows = await tx[model].findMany({ where: { listId: guest.id }, select: { [field]: true, addedAt: true } });
    await tx[model].createMany({ data: rows.map(row => ({ ...row, listId: target.id })), skipDuplicates: true });
    await tx[model].deleteMany({ where: { listId: guest.id } });
  }
  await tx.shoppingImport.updateMany({ where: { listId: guest.id }, data: { listId: target.id } });
  await tx.shoppingList.update({ where: { id: guest.id }, data: { mergedAt: new Date() } });
}

const orderBy = [{ addedAt: 'asc' }, { id: 'asc' }];
export async function snapshot(tx, session) {
  const result = { cart: [], favorites: [], branches: [], total: '0', counts: { cart: 0, favorites: 0 } };
  if (!session) return result;
  const where = await owner(tx, session, false);
  const list = await tx.shoppingList.findUnique({ where, include: {
    favorites: { orderBy, include: { product: { select: { ...productSelect, status: true,
      items: { where: publicStock, select: itemSelect } } } } },
    cart: { orderBy, include: { item: { select: { ...itemSelect, status: true,
      reservations: { where: activeReservation, select: { id: true }, take: 1 }, transfers:transferSelection,
      branch: { select: { publicSlug: true, name: true, address: true, city: true, active: true } },
      product: { select: { ...productSelect, status: true } } } } } },
  } });
  if (!list || list.mergedAt) return result;
  const branches = new Map();
  for (const { id, product } of list.favorites) {
    const published = product.status === 'PUBLISHED' && product.category.status === 'PUBLISHED';
    const card = published ? representative(product.items.map(item => project(product, item))) : null;
    result.favorites.push({ id, key: published ? product.slug : null, product: card });
  }
  let sum = 0n;
  for (const { id, item } of list.cart) {
    const published = item.product.status === 'PUBLISHED' && item.product.category.status === 'PUBLISHED';
    const held = item.reservations.length > 0;
    const moving = !!item.transfers?.length;
    const atBranch = published && !held && !moving && item.status === 'AT_BRANCH' && item.branch?.active;
    let reason = 'Экземпляр недоступен';
    if (!published) reason = 'Изделие больше недоступно';
    else if (moving) reason = 'В перемещении';
    else if (held) reason = 'Экземпляр зарезервирован';
    else if (item.status === 'SOLD') reason = 'Продано';
    else if (item.status === 'IN_TRANSIT') reason = 'В перемещении';
    const card = atBranch ? project(item.product, item) : null;
    if (atBranch && !card) reason = 'Фотографии экземпляра недоступны';
    else if (atBranch) reason = item.priceKopecks === null ? 'Цена не указана' : null;
    if (card) branches.set(item.branch.publicSlug, branchDto(item.branch));
    if (!reason) sum += item.priceKopecks;
    result.cart.push({ id, key: published ? item.sku : null, reason,
      product: card });
  }
  result.total = sum.toString();
  result.branches = [...branches.values()];
  result.counts = { cart: result.cart.length, favorites: result.favorites.length };
  return result;
}

export async function changeLine(tx, session, kind, value, remove) {
  const where = await owner(tx, session, true);
  const model = kind === 'cart' ? tx.cartLine : tx.favorite;
  if (remove) {
    await model.deleteMany({ where: { id: value, list: where } });
    return;
  }
  const entity = kind === 'cart'
    ? await tx.item.findFirst({ where: { sku: value, ...publicStock, priceKopecks: { gt: 0 }, product: publishedProduct }, select: { id: true } })
    : await tx.product.findFirst({ where: { slug: value, ...publishedProduct, items: { some: publicStock } }, select: { id: true } });
  if (!entity) deny(409);
  const list = await ensureList(tx, where);
  await model.createMany({ data: [{ listId: list.id, [kind === 'cart' ? 'itemId' : 'productId']: entity.id }], skipDuplicates: true });
}

export async function importLegacy(tx, session, batch) {
  const where = await owner(tx, session, true);
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${batch.importId}, 5))`;
  const prior = await tx.shoppingImport.findUnique({ where: { id: batch.importId }, include: { list: true } });
  if (prior) {
    if (!Object.entries(where).every(([key, value]) => prior.list[key] === value)) deny(409);
    return prior.result;
  }
  const list = await ensureList(tx, where);
  const result = { added: 0, matched: 0, missing: 0 };
  for (const [field, model, line, fk, key] of [
    ['favorites',tx.product,tx.favorite,'productId','slug'], ['cart',tx.item,tx.cartLine,'itemId','sku'],
  ]) {
    const keys = [...new Set(batch[field])];
    const rows = await model.findMany({ where: { [key]: { in: keys } }, select: { id: true } });
    const { count } = await line.createMany({ data: rows.map(row => ({ listId: list.id, [fk]: row.id })), skipDuplicates: true });
    result.added += count;
    result.matched += rows.length - count;
    result.missing += keys.length - rows.length;
  }
  await tx.shoppingImport.create({ data: { id: batch.importId, listId: list.id, result } });
  return result;
}

export async function moveToFavorites(tx, session, id) {
  const where = await owner(tx, session, true);
  const line = await tx.cartLine.findFirst({ where: { id, list: where },
    select: { listId: true, item: { select: { product: { select: { id: true, status: true, category: { select: { status: true } } } } } } } });
  if (!line) return;
  if (line.item.product.status !== 'PUBLISHED' || line.item.product.category.status !== 'PUBLISHED') deny(409);
  await tx.favorite.createMany({ data: [{ listId: line.listId, productId: line.item.product.id }], skipDuplicates: true });
  await tx.cartLine.delete({ where: { id } });
}
