import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { same } from './admin-catalog-policy.js';
import { itemScope } from './item-policy.js';
import { publicStock, publishedProduct, itemSelect, productSelect, project } from './catalog.service.js';
import { reservationDurationMs, safeReleasePaymentStates, canReleaseReservation } from './reservation-policy.js';

const denied = message => ({ status: 409, message });
const ok = result => ({ status: 200, result });
const dto = r => ({ id: r.id, itemId: r.itemId, branchId: r.branchId, purpose: r.purpose,
  status: r.status, paymentState: r.paymentState, createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(), releasedAt: r.releasedAt?.toISOString() ?? null });
const now = async tx => (await tx.$queryRaw`SELECT clock_timestamp()::timestamptz(3) AS now`)[0].now;
const lockItem = (tx, id) => tx.$queryRaw`SELECT id FROM "Item" WHERE id = ${id}::uuid FOR UPDATE`;
const transaction = (db, work) => db.$transaction(work, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 });

function authorize(actor) {
  // Until cancellation/confirmation permissions are approved: no STAFF mutation.
  if (!actor || !['OWNER', 'MANAGER'].includes(actor.role)) reject(403);
}
async function scopedItem(tx, actor, id) {
  authorize(actor);
  await lockItem(tx, id);
  const item = await tx.item.findFirst({ where: { id, ...itemScope(actor) }, select: { id: true, branchId: true } });
  if (!item) reject(404);
  return item;
}

// The caller must already have the Item lock and a freshly authorized actor.
// Receipts include business conflicts; a retry cannot silently become a new hold.
async function operation(tx, actor, operationId, input, work) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${operationId}, 701))`;
  const previous = await tx.reservationOperation.findUnique({ where: { id: operationId } });
  if (previous) return previous.actorId === actor.id && same(previous.input, input)
    ? previous.outcome : denied('Идентификатор операции уже использован.');
  const outcome = await work();
  await tx.reservationOperation.create({ data: { id: operationId, actorId: actor.id, input, outcome } });
  return outcome;
}

async function record(tx, row, action, actorId, requestId) {
  await tx.item.update({ where: { id: row.itemId }, data: { version: { increment: 1 } } });
  await tx.auditEvent.create({ data: { objectType: 'Item', objectId: row.itemId, branchId: row.branchId,
    actorId, requestId, action, changes: { reservation: dto(row) } } });
}

// Internal transaction primitives; never pass a client-supplied actor here.
// The public service below uses the existing live ADMIN-session/branch policy.
export async function reserveInTransaction(tx, actor, { itemId, purpose, operationId }, requestId) {
  if (!Object.hasOwn(reservationDurationMs, purpose)) reject(400);
  const item = await scopedItem(tx, actor, itemId);
  return operation(tx, actor, operationId, { action: 'CREATE', itemId, purpose }, async () => {
    const available = await tx.item.findFirst({ where: { id: itemId, ...publicStock,
      priceKopecks: { gt: 0 }, product: publishedProduct }, select: { ...itemSelect, product: { select: productSelect } } });
    if (!available || !project(available.product, available)) return denied('Экземпляр недоступен для резервирования.');
    const createdAt = await now(tx);
    const row = await tx.reservation.create({ data: { itemId, branchId: item.branchId, createdById: actor.id,
      purpose, createdAt, expiresAt: new Date(+createdAt + reservationDurationMs[purpose]),
      // 07.1 has no payment initiation path. A future payment service MUST mark
      // PENDING/UNKNOWN under the same Item lock before calling its provider.
      paymentState: 'NOT_STARTED' } });
    await record(tx, row, 'RESERVATION_CREATED', actor.id, requestId);
    return { status: 201, result: dto(row) };
  });
}

async function releaseLocked(tx, reservation, status, actorId, requestId) {
  if (reservation.status !== 'ACTIVE') return ok(dto(reservation));
  if (!canReleaseReservation(reservation.paymentState)) return denied('Освобождение заблокировано: статус оплаты небезопасен.');
  const time = await now(tx);
  if (status === 'EXPIRED' && reservation.expiresAt > time) return ok(dto(reservation));
  const result = await tx.reservation.updateMany({ where: { id: reservation.id, status: 'ACTIVE',
    paymentState: { in: [...safeReleasePaymentStates] }, ...(status === 'EXPIRED' && { expiresAt: { lte: time } }) },
    data: { status, releasedAt: time } });
  if (result.count !== 1) return denied('Резерв изменился. Проверьте актуальные данные.');
  const row = await tx.reservation.findUniqueOrThrow({ where: { id: reservation.id } });
  await record(tx, row, 'RESERVATION_' + status, actorId, requestId);
  return ok(dto(row));
}

export async function cancelInTransaction(tx, actor, { reservationId, operationId }, requestId) {
  authorize(actor);
  const reference = await tx.reservation.findUnique({ where: { id: reservationId }, select: { itemId: true, branchId: true } });
  if (!reference) reject(404);
  const item = await scopedItem(tx, actor, reference.itemId);
  if (actor.role !== 'OWNER' && item.branchId !== reference.branchId && !await tx.branch.findFirst({
    where: { id: reference.branchId, ...itemScope(actor).branch }, select: { id: true }
  })) reject(404);
  return operation(tx, actor, operationId, { action: 'CANCEL', reservationId }, async () => {
    const row = await tx.reservation.findUniqueOrThrow({ where: { id: reservationId } });
    return releaseLocked(tx, row, 'CANCELLED', actor.id, requestId);
  });
}

export const createReservation = (db, session, input, requestId) =>
  inventoryTransaction(db, session, (tx, actor) => reserveInTransaction(tx, actor, input, requestId));
export const cancelReservation = (db, session, input, requestId) =>
  inventoryTransaction(db, session, (tx, actor) => cancelInTransaction(tx, actor, input, requestId));

// Both worker and future payment writers must acquire Item FIRST, then re-read
// the reservation by ID; never release by itemId alone or by a stale snapshot.
export function expireReservation(db, id) {
  return transaction(db, async tx => {
    const reference = await tx.reservation.findUnique({ where: { id }, select: { itemId: true } });
    if (!reference) return null;
    await lockItem(tx, reference.itemId);
    const row = await tx.reservation.findUniqueOrThrow({ where: { id } });
    return releaseLocked(tx, row, 'EXPIRED', null, undefined);
  });
}
export async function expireDueReservations(db, limit = 100) {
  const cutoff = await now(db);
  const rows = await db.reservation.findMany({ where: { status: 'ACTIVE', expiresAt: { lte: cutoff },
    paymentState: { in: [...safeReleasePaymentStates] } }, orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    take: limit, select: { id: true } });
  for (const { id } of rows) await expireReservation(db, id);
}
export function startReservationExpiry(db, logger) {
  let running;
  const tick = () => {
    if (!running) running = expireDueReservations(db).catch(() => logger.error('Reservation expiry failed'))
      .finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 15000);
  timer.unref();
  tick();
  return async () => { clearInterval(timer); await running; };
}
