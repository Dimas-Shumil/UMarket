import { transferSelection,openTransfer } from './transfer-policy.js';
import { activeReservation, canReleaseReservation } from './reservation-policy.js';
import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { conflict, same } from './admin-catalog-policy.js';
import { publicImagePath } from './catalog.service.js';
import { itemScope, nextItemStatus, readyPhotoCount, requireItemAction, validateIntake, validateItemFields } from './item-policy.js';

const branch = { id: true, name: true, address: true, active: true, timezone: true };
const category = { slug: true, name: true, status: true };
const product = { id: true, name: true, slug: true, status: true, category: { select: category } };
const employee = { firstName: true, lastName: true, user: { select: { email: true } } };
const media = { orderBy: { position: 'asc' }, include: { asset: true } };
const reservationSelect = { where: activeReservation, select: { id: true, paymentState: true }, take: 1 };
const include = {
  reservations: reservationSelect, transfers:transferSelection,
  branch: { select: branch },
  product: { select: { ...product, media } },
  receivedBy: { select: employee },
  stones: { orderBy: { id: 'asc' } },
  media,
  documents: { select: { id: true, kind: true, caption: true }, orderBy: { position: 'asc' } },
  _count: { select: { prices: true, cartLines: true } }
};
const inventoryActions = ['ITEM_CREATED', 'ITEM_EDIT', 'ITEM_PRICE', 'ITEM_RECEIVE',
  'ITEM_INSPECT', 'ITEM_ARCHIVE', 'ITEM_RESTORE', 'ITEM_DELETE'];
const unusedAsset = {
  orderMedia: { none: {} }, fittingMedia: { none: {} }, saleMedia: { none: {} }, orderDocuments: { none: {} }, saleDocuments: { none: {} }, productMediaLinks: { none: {} }, itemMediaLinks: { none: {} },
  branchMediaLinks: { none: {} }, itemDocumentLinks: { none: {} }
};
const json = value => JSON.parse(JSON.stringify(value, (_key, entry) => typeof entry === 'bigint' ? entry.toString() : entry));
const fullName = actor => actor && ([actor.firstName, actor.lastName].filter(Boolean).join(' ') || actor.user.email);

async function getItem(tx, actor, id) {
  const row = await tx.item.findFirst({ where: { id, ...itemScope(actor) }, include });
  if (!row) reject(404);
  return row;
}

function available(item) {
  return item.status === 'AT_BRANCH' && Boolean(item.branch?.active) && !item.reservations.length && !item.transfers?.length;
}

function visible(item) {
  return available(item) && item.product.status === 'PUBLISHED' && item.product.category.status === 'PUBLISHED' &&
    (item.condition === 'NEW' || readyPhotoCount(item.media) > 0);
}

function itemSummary(item) {
  const { id, sku, uin, condition, status, branch, priceKopecks, version, receivedAt } = item;
  const { media: _media, ...model } = item.product;
  return { id, sku, uin, condition, status, branch, priceKopecks: priceKopecks?.toString() ?? null, version, receivedAt,
    product: model, transfer:item.transfers?.[0]??null, reserved: item.reservations.length > 0, available: available(item), visible: visible(item) };
}

const characteristicNames = [
  'sku', 'uin', 'manufacturerSku', 'condition', 'metal', 'color', 'fineness', 'weightGrams',
  'sizeValue', 'sizeUnit', 'conditionDescription', 'defects', 'completeness'
];
const characteristics = item => ({
  ...Object.fromEntries(characteristicNames.map(name => [name, item[name]])),
  stones: (item.stones || []).map(({ kind, quantity, carats, cut, color, clarity, characteristics }) =>
    ({ kind, quantity, carats, cut, color, clarity, characteristics }))
});

function detail(item, actor) {
  const commands = [];
  if (item.branch?.active && item.product.status !== 'ARCHIVED') {
    if (['DRAFT', 'INSPECTION'].includes(item.status)) commands.push('edit', 'media', 'receive');
    if (actor.role !== 'STAFF') {
      if (item.status === 'AT_BRANCH') commands.push('edit', 'media');
      if (['DRAFT', 'INSPECTION', 'AT_BRANCH'].includes(item.status)) commands.push('price');
      if (item.status === 'ARCHIVED') commands.push('restore');
    }
  }
  if (actor.role !== 'STAFF') {
    if (item.status === 'AT_BRANCH' && item.branch?.active) commands.push('inspect');
    if (['DRAFT', 'INSPECTION', 'AT_BRANCH'].includes(item.status)) commands.push('archive');
    if (actor.role === 'OWNER' && item.status === 'DRAFT' && !item.receivedAt && !item.documents.length &&
        !item._count.prices && !item._count.cartLines) commands.push('delete');
  }
  if (item.reservations.length) { const priceAllowed = commands.includes('price') && canReleaseReservation(item.reservations[0].paymentState); commands.splice(0,commands.length,...(priceAllowed?['price']:[])); }
  if(item.transfers?.length)commands.splice(0);
  return json({ ...itemSummary(item), ...characteristics(item), stones: item.stones.map(stone => ({
    id: stone.id, kind: stone.kind, quantity: stone.quantity, carats: stone.carats,
    cut: stone.cut, color: stone.color, clarity: stone.clarity, notes: stone.characteristics?.notes ?? null
  })), receivedBy: fullName(item.receivedBy), documents: item.documents,
    photoCount: readyPhotoCount(item.media), modelPhotoCount: readyPhotoCount(item.product.media),
    commands, identityLocked: Boolean(item.receivedAt) || item.status !== 'DRAFT' });
}

export async function listItems(db, actor, { q, branchId, productId, condition, status, page, limit }) {
  const search = q && { OR: [...['sku', 'uin'].map(field => ({ [field]: { contains: q, mode: 'insensitive' } })), {product:{name:{contains:q,mode:'insensitive'}}}] };
  const where = { ...itemScope(actor), ...(branchId && { branchId }), ...(productId && { productId }),
    ...(condition && { condition }), ...(status && { status }), ...search };
  const [total, rows] = await db.$transaction([
    db.item.count({ where }),
    db.item.findMany({ where, orderBy: [{ sku: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
      include: { branch: { select: branch }, product: { select: product }, media, reservations: reservationSelect, transfers:transferSelection } })
  ], { isolationLevel: 'RepeatableRead' });
  const incomingWhere={...openTransfer,...(actor.role==='OWNER'?{}:{destinationBranch:itemScope(actor).branch}),...(branchId&&{destinationBranchId:branchId}),item:{...(productId&&{productId}),...(condition&&{condition}),...search}};
  const [incomingTotal,incoming]=await db.$transaction([db.transfer.count({where:incomingWhere}),db.transfer.findMany({where:incomingWhere,take:20,orderBy:{expectedArrivalAt:'asc'},select:{id:true,status:true,expectedArrivalAt:true,sourceBranch:{select:{name:true}},destinationBranch:{select:{name:true}},item:{select:{sku:true,product:{select:{name:true}}}}}})]);
  return { total, page, limit, rows: rows.map(itemSummary), incomingTotal, incoming };

}

export async function listItemProducts(db, { q, id }) {
  const where = { ...(id && { id }), status: { not: 'ARCHIVED' }, category: { status: { not: 'ARCHIVED' } },
    ...(q && { OR: ['name', 'slug'].map(field => ({ [field]: { contains: q, mode: 'insensitive' } })) }) };
  const rows = await db.product.findMany({ where, select: product, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 30 });
  return { rows };
}

export const itemDetail = async (db, actor, id) => detail(await getItem(db, actor, id), actor);

export async function itemHistory(db, actor, id, { page, limit }) {
  return db.$transaction(async tx => {
    await getItem(tx, actor, id);
    const orderBy = [{ occurredAt: 'desc' }, { id: 'desc' }];
    const where = { objectType: 'Item', objectId: id, ...itemScope(actor) };
    const total = await tx.auditEvent.count({ where });
    const rows = await tx.auditEvent.findMany({ where, orderBy, skip: (page - 1) * limit, take: limit,
      select: { action: true, occurredAt: true, changes: true, actor: { select: employee } } });
    return { total, page, limit, rows: rows.map(({ action, occurredAt, changes, actor }) => ({
      action, occurredAt, employee: fullName(actor), before: changes?.before, after: changes?.after,
      transfer:changes?.transfer, reservation: changes?.reservation, sale: changes?.sale, noChange: changes?.noChange, reason: changes?.reason, previousStatus: changes?.previousStatus, status: changes?.status
    })) };
  }, { isolationLevel: 'RepeatableRead' });
}

const prepareStones = (input, previous = []) => input.map(({ id, notes, ...fields }) => {
  const original = id && previous.find(stone => stone.id === id);
  if (id && !original) conflict('Одна из вставок изменилась. Сверьте актуальные данные.');
  const metadata = original?.characteristics;
  const characteristics = {
    ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}),
    ...(notes !== undefined && { notes })
  };
  return { ...fields, ...(id && { id }), ...(Object.keys(characteristics).length && { characteristics }) };
});

async function assertDeletable(tx, item) {
  if (item.status !== 'DRAFT' || item.receivedAt || item.documents.length || item._count.prices || item._count.cartLines ||
      !await tx.auditEvent.findFirst({ where: { objectType: 'Item', objectId: item.id, action: 'ITEM_CREATED' } })) {
    conflict('Удалить можно только ошибочный черновик без приёмки, документов, истории цен и связей с корзиной.');
  }
}

async function deleteDraft(tx, item) {
  await tx.itemStone.deleteMany({ where: { itemId: item.id } });
  await tx.itemMedia.deleteMany({ where: { itemId: item.id } });
  await tx.asset.updateMany({ where: {
    storageKind: 'UPLOAD', ...unusedAsset,
    OR: [
      { id: { in: item.media.map(link => link.assetId) }, state: 'READY' },
      { uploadScope: 'item:' + item.id, state: 'STAGED' }
    ]
  }, data: { state: 'DELETING', access: 'PRIVATE', expiresAt: new Date() } });
  await tx.item.delete({ where: { id: item.id } });
}

async function validateFiles(links, storage) {
  const uploads = links.filter(({ asset, kind }) => kind === 'photo' && asset.storageKind === 'UPLOAD' &&
    asset.state === 'READY' && publicImagePath(asset));
  if (uploads.length && !storage) conflict('Хранилище фотографий недоступно.');
  for (const { asset } of uploads) {
    for (const variant of ['thumb', 'medium', 'large']) {
      try { await storage.file(asset.id, variant); }
      catch { conflict('Одна из фотографий недоступна. Загрузите её заново.'); }
    }
  }
}

export function changeItem(db, session, action, id, input, requestId, storage) {
  return inventoryTransaction(db, session, async (tx, actor) => {
    const { operationId, ...payload } = input;
    const eventAction = action === 'create' ? 'ITEM_CREATED' : 'ITEM_' + action.toUpperCase();
    const prior = await tx.auditEvent.findFirst({ where: {
      objectType: 'Item', action: { in: inventoryActions }, changes: { path: ['operationId'], equals: operationId }
    } });
    if (prior) {
      if (prior.objectId !== id || prior.actorId !== actor.id || prior.action !== eventAction || !same(prior.changes.input, payload)) {
        conflict('Идентификатор операции уже использован.');
      }
      if (action === 'delete' && actor.role === 'OWNER') return { id, deleted: true };
      return detail(await getItem(tx, actor, id), actor);
    }
    const log = (branchId, changes) => tx.auditEvent.create({ data: {
      objectType: 'Item', objectId: id, actorId: actor.id, branchId, action: eventAction, requestId,
      changes: json({ ...changes, operationId, input: payload })
    } });

    if (action === 'create') {
      const { id, branchId, productId, stones = [], ...fields } = payload;
      if (await tx.auditEvent.findFirst({ where: { objectType: 'Item', objectId: id, action: 'ITEM_DELETE' } })) {
        conflict('Черновик уже удалён. Создайте новый.');
      }
      if (!await tx.branch.findFirst({ where: { id: branchId, active: true,
        ...itemScope(actor).branch }, select: { id: true } })) reject(404);
      const model = await tx.product.findFirst({ where: { id: productId, status: { not: 'ARCHIVED' },
        category: { status: { not: 'ARCHIVED' } } }, select: { id: true } });
      if (!model) reject(404);
      validateItemFields(fields);
      await tx.item.create({ data: { ...fields, id, branchId, productId, stones: { create: prepareStones(stones) } } });
      const created = await getItem(tx, actor, id);
      await log(branchId, { after: characteristics(created), status: created.status });
      return detail(created, actor);
    }

    // Lock before deleting or checking relations. Foreign keys serialize competing cart and media writers.
    await tx.$queryRaw`SELECT id FROM "Item" WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await getItem(tx, actor, id);
    requireItemAction(before, actor, action);
    if (before.version !== payload.version) conflict('Экземпляр изменился в другой вкладке. Сверьте актуальную версию.');

    if (action === 'delete') {
      await assertDeletable(tx, before);
      await deleteDraft(tx, before);
      await log(before.branchId, { before: characteristics(before), previousStatus: before.status });
      return { id, deleted: true };
    }

    let changes;
    let data;
    if (action === 'edit') {
      const { version, stones, ...fields } = payload;
      if ((before.receivedAt || before.status !== 'DRAFT') &&
          ['sku', 'uin', 'condition'].some(key => key in fields && fields[key] !== before[key])) {
        conflict('Артикул, УИН и состояние можно исправить только в черновике до приёмки.');
      }
      const updated = { ...before, ...fields, stones: stones === undefined ? before.stones : prepareStones(stones, before.stones) };
      validateItemFields(updated);
      if (before.receivedAt && before.status === 'AT_BRANCH') validateIntake(updated);
      const oldFields = json(characteristics(before));
      const newFields = json(characteristics(updated));
      if (same(oldFields, newFields)) {
        await log(before.branchId, { noChange: true });
        return detail(before, actor);
      }
      data = fields;
      if (stones !== undefined) data.stones = { deleteMany: {}, create: updated.stones };
      changes = { before: oldFields };
    } else if (action === 'price') {
      const priceKopecks = BigInt(payload.priceKopecks);
      if (priceKopecks === before.priceKopecks) {
        await log(before.branchId, { noChange: true });
        return detail(before, actor);
      }
      data = { priceKopecks };
      await tx.itemPriceHistory.create({ data: {
        itemId: id, actorId: actor.id, currency: 'RUB', priceKopecks, reason: payload.reason
      } });
      changes = { before: before.priceKopecks, after: priceKopecks, reason: payload.reason };
    } else {
      const status = nextItemStatus(before.status, action);
      data = { status };
      if (action === 'receive') {
        validateIntake(before);
        await validateFiles(before.media, storage);
        if (before.condition === 'NEW' && !readyPhotoCount(before.media)) await validateFiles(before.product.media, storage);
        if (!before.receivedAt) Object.assign(data, { receivedAt: new Date(), receivedById: actor.id });
      }
      changes = { previousStatus: before.status, status, reason: payload.reason };
    }

    const result = await tx.item.updateMany({ where: { id, version: payload.version }, data: {
      ...Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'stones')), version: { increment: 1 }
    } });
    if (result.count !== 1) conflict('Экземпляр изменился. Обновите данные.');
    if (data.stones) await tx.item.update({ where: { id }, data: { stones: data.stones } });
    const after = await getItem(tx, actor, id);
    if (action === 'edit') changes.after = characteristics(after);
    await log(before.branchId, changes);
    return detail(after, actor);
  });
}
