import { demoStock } from './commerce.service.js';
import { openTransfer, auditTransfer } from './transfer-policy.js';
import { randomUUID } from 'node:crypto';
import { equal } from '../config/auth.js';
import { lockedSettings } from './trade-settings.service.js';
import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { same } from './admin-catalog-policy.js';
import { itemScope } from './item-policy.js';
import { publicStock, publishedProduct, itemSelect, productSelect, project } from './catalog.service.js';
import { reservationDurationMs, safeReleasePaymentStates, canReleaseReservation } from './reservation-policy.js';

export const denied = message => ({ status: 409, message });
export const ok = result => ({ status: 200, result });
export const dto = r => ({ id: r.id, itemId: r.itemId, branchId: r.branchId, purpose: r.purpose,
  origin: r.origin, phase: r.phase, status: r.status, paymentState: r.paymentState, createdAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(), releasedAt: r.releasedAt?.toISOString() ?? null, reservedPriceKopecks: r.reservedPriceKopecks?.toString() ?? null, extensionCount: r.extensionCount ?? 0 });
export const now = async tx => (await tx.$queryRaw`SELECT clock_timestamp()::timestamptz(3) AS now`)[0].now;
export const lockItem = (tx, id) => tx.$queryRaw`SELECT id FROM "Item" WHERE id = ${id}::uuid FOR UPDATE`;
const transaction = (db, work) => db.$transaction(work, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 10000 });

function authorize(actor, staff = false) {
  if (!actor || !['OWNER', 'MANAGER', ...(staff ? ['STAFF'] : [])].includes(actor.role)) reject(403);
}
export async function scopedItem(tx, actor, id, staff = false) {
  authorize(actor, staff);
  await lockItem(tx, id);
  const item = await tx.item.findFirst({ where: { id, ...itemScope(actor) }, select: { id: true, branchId: true } });
  if (!item) reject(404);
  return item;
}

// The caller must already have the Item lock and a freshly authorized actor.
// Receipts include business conflicts; a retry cannot silently become a new hold.
export async function operation(tx, actor, operationId, input, work) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${operationId}, 701))`;
  const previous = await tx.reservationOperation.findUnique({ where: { id: operationId } });
  if (previous) return previous.actorId === actor.id && same(previous.input, input)
    ? previous.outcome : denied('Идентификатор операции уже использован.');
  const outcome = await work();
  await tx.reservationOperation.create({ data: { id: operationId, actorId: actor.id, input, outcome } });
  return outcome;
}

export async function record(tx, row, action, actorId, requestId) {
  await tx.item.update({ where: { id: row.itemId }, data: { version: { increment: 1 } } });
  await tx.auditEvent.create({ data: { objectType: 'Item', objectId: row.itemId, branchId: row.branchId,
    actorId, requestId, action, changes: { reservation: dto(row) } } });
}

// Internal transaction primitives; never pass a client-supplied actor here.
// The public service below uses the existing live ADMIN-session/branch policy.
// A deterministic secret derived from the unique reservation ID is recoverable on
// replay without storing the plaintext in receipts or logs. Keep AUTH_MASTER_KEY stable.
export const reservationCode = (security, id) => security.digest('reservation-code-v1', id).slice(0, 16).toUpperCase();
export const codeDigest = (security, id, code) => security.digest('reservation-proof-v1', id + ':' + code);
const identityDigest = (security, input) => security.digest('reservation-identity-v1', JSON.stringify([input.customerName, input.customerPhone]));
const withCode = (outcome, security) => outcome.status < 300 && outcome.result?.id
  ? { ...outcome, result: { ...outcome.result, confirmationCode: reservationCode(security, outcome.result.id) } } : outcome;
// Common primitive: caller has checked availability, authority and locked Item.
export async function createLockedReservation(tx,data,security,requestId){
  const id=randomUUID();
  const row=await tx.reservation.create({data:{...data,id,codeDigest:codeDigest(security,id,reservationCode(security,id)),paymentState:'NOT_STARTED'}});
  await record(tx,row,'RESERVATION_CREATED',data.createdById??null,requestId);
  return row;
}
export async function reserveInTransaction(tx, actor, { itemId, purpose, operationId, customerName, customerPhone }, requestId, security) {
  if (!Object.hasOwn(reservationDurationMs, purpose) || !customerName || !customerPhone || !security) reject(400);
  const item = await scopedItem(tx, actor, itemId, true);
  const outcome = await operation(tx, actor, operationId, { action: 'CREATE', itemId, purpose,
    identity: identityDigest(security, {customerName,customerPhone}) }, async () => {
    const available = await tx.item.findFirst({ where: { id: itemId, ...publicStock,
      priceKopecks: { gt: 0 }, product: publishedProduct }, select: { ...itemSelect, isDemo:true, product: { select: {...productSelect,isDemo:true} } } });
    if (!available || demoStock(available) || !project(available.product, available)) return denied('Экземпляр недоступен для резервирования.');
    const settings = await lockedSettings(tx, 'reservations');
    const createdAt = await now(tx);
    const hours = settings[{PURCHASE:'purchaseHours',FITTING:'fittingHours',PICKUP:'pickupHours'}[purpose]];
    // operationId is unique, but reservation ID is independently generated.
    const row = await createLockedReservation(tx,{itemId,branchId:item.branchId,createdById:actor.id,purpose,createdAt,
      expiresAt:new Date(+createdAt+hours*3600000),reservedPriceKopecks:available.priceKopecks,customerName,customerPhone,policyVersion:settings.version},security,requestId);
    return { status: 201, result: dto(row) };
  });
  return withCode(outcome, security);
}

export async function verifyReservationCode(tx, row, code, security, time) {
  if (!row.codeDigest || !security || !code) return false;
  if (row.blockedUntil && row.blockedUntil > time) return false;
  if (equal(row.codeDigest, codeDigest(security,row.id,code))) {
    if (row.failedAttempts || row.blockedUntil) await tx.reservation.update({ where: {id:row.id}, data: {failedAttempts:0,blockedUntil:null} });
    return true;
  }
  const attempts = row.blockedUntil ? 1 : row.failedAttempts + 1;
  await tx.reservation.update({where:{id:row.id},data:{failedAttempts:attempts,blockedUntil:attempts>=5?new Date(+time+15*60000):null}});
  return false;
}

export async function releaseLocked(tx, reservation, status, actorId, requestId, orderContext=false) {
  if(reservation.origin==='FITTING'&&orderContext!=='FITTING')return denied('Резерв управляется примеркой.');
  if(reservation.origin==='ORDER'&&orderContext!==true)return denied('Резерв управляется заказом.');
  if (reservation.status !== 'ACTIVE') return status === 'CANCELLED' && reservation.status === 'COMPLETED' ? denied('Резерв завершён продажей.') : ok(dto(reservation));
  if (!canReleaseReservation(reservation.paymentState)) return denied('Освобождение заблокировано: статус оплаты небезопасен.');
  if(status==='EXPIRED' && await tx.transfer.findFirst({where:{itemId:reservation.itemId,...openTransfer},select:{id:true}})) return ok(dto(reservation));
  const time = await now(tx);
  if (status === 'EXPIRED' && reservation.expiresAt > time) return ok(dto(reservation));
  if(status==='CANCELLED'){
    const t=await tx.transfer.findFirst({where:{reservationId:reservation.id,status:{in:['REQUESTED','READY']}}});
    if(t){const updated=await tx.transfer.update({where:{id:t.id},data:{status:'CANCELLED',cancelledAt:time,cancelledById:actorId,version:{increment:1}}});await auditTransfer(tx,updated,actorId,requestId,'TRANSFER_CANCEL',t,'Отмена связанного резерва',reservation);}
  }
  const result = await tx.reservation.updateMany({ where: { id: reservation.id, status: 'ACTIVE',
    paymentState: { in: [...safeReleasePaymentStates] }, ...(status === 'EXPIRED' && { expiresAt: { lte: time } }) },
    data: { status, releasedAt: time } });
  if (result.count !== 1) return denied('Резерв изменился. Проверьте актуальные данные.');
  const row = await tx.reservation.findUniqueOrThrow({ where: { id: reservation.id } });
  await record(tx, row, 'RESERVATION_' + status, actorId, requestId);
  return ok(dto(row));
}

export const expireLocked=(tx,row,actorId,requestId)=>releaseLocked(tx,row,'EXPIRED',actorId,requestId);

export async function cancelInTransaction(tx, actor, { reservationId, operationId }, requestId) {
  authorize(actor);
  const reference = await tx.reservation.findFirst({ where: { id: reservationId, ...itemScope(actor) }, select: { itemId: true, branchId: true } });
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

export const createReservation = (db, session, input, requestId, security) =>
  inventoryTransaction(db, session, (tx, actor) => reserveInTransaction(tx, actor, input, requestId, security));
export const cancelReservation = (db, session, input, requestId) =>
  inventoryTransaction(db, session, (tx, actor) => cancelInTransaction(tx, actor, input, requestId));

// Both worker and future payment writers must acquire Item FIRST, then re-read
// the reservation by ID; never release by itemId alone or by a stale snapshot.
export async function expireReservation(db, id) {
  const linked=await db.orderItem.findUnique({where:{reservationId:id},select:{orderId:true}});
  if(linked){const {expireOrder}=await import('./order.service.js');return expireOrder(db,linked.orderId);}
  return transaction(db, async tx => {
    const reference = await tx.reservation.findUnique({ where: { id }, select: { itemId: true } });
    if (!reference) return null;
    await lockItem(tx, reference.itemId);
    const row = await tx.reservation.findUniqueOrThrow({ where: { id } });
    return releaseLocked(tx, row, 'EXPIRED', null, undefined);
  });
}
export async function expireDueReservations(db, limit = 100, security) {
  const cutoff = await now(db);
  const rows = await db.reservation.findMany({ where: { status: 'ACTIVE', expiresAt: { lte: cutoff },
    origin:'EMPLOYEE', paymentState: { in: [...safeReleasePaymentStates] }, item:{transfers:{none:openTransfer}} }, orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    take: limit, select: { id: true } });
  for (const { id } of rows) await expireReservation(db, id);
  const {expireDueOrders}=await import('./order.service.js');
  await expireDueOrders(db,limit,security);
  const {expireDueFittings}=await import('./fitting.service.js');await expireDueFittings(db,limit,security);
}
export function startReservationExpiry(db, logger, security) {
  let running;
  const tick = () => {
    if (!running) running = expireDueReservations(db,100,security).catch(() => logger.error('Reservation expiry failed'))
      .finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, 15000);
  timer.unref();
  tick();
  return async () => { clearInterval(timer); await running; };
}

export const editReservation = (db, session, input, requestId, security, action) => inventoryTransaction(db, session, async (tx, actor) => {
  authorize(actor);
  const ref = await tx.reservation.findFirst({where:{id:input.reservationId,...itemScope(actor)},select:{itemId:true,branchId:true}});
  if (!ref) reject(404);
  await scopedItem(tx,actor,ref.itemId);
  const fingerprint = action === 'IDENTIFY' ? {identity:identityDigest(security,input), reservedPriceKopecks:input.reservedPriceKopecks, reason:input.reason} : {hours:input.hours,reason:input.reason};
  const outcome = await operation(tx,actor,input.operationId,{action,reservationId:input.reservationId,...fingerprint},async()=>{
    const row=await tx.reservation.findUniqueOrThrow({where:{id:input.reservationId}}), time=await now(tx);
    if (row.origin!=='EMPLOYEE') return denied('Резерв управляется заказом.');
    if (row.status!=='ACTIVE' || row.expiresAt<=time || !canReleaseReservation(row.paymentState)) return denied('Резерв недоступен для изменения.');
    if(await tx.transfer.findFirst({where:{itemId:row.itemId,...openTransfer},select:{id:true}}))return denied('Срок и данные резерва заблокированы перемещением.');
    let data;
    if(action==='IDENTIFY') {
      if(row.codeDigest || row.reservedPriceKopecks!==null) return denied('Покупатель уже идентифицирован.');
      data={customerName:input.customerName,customerPhone:input.customerPhone,reservedPriceKopecks:BigInt(input.reservedPriceKopecks),codeDigest:codeDigest(security,row.id,reservationCode(security,row.id))};
    } else {
      if(row.purpose==='PURCHASE'||row.extensionCount>=1) return denied('Продление недоступно.');
      data={expiresAt:new Date(+row.expiresAt+input.hours*3600000),extensionCount:1};
    }
    const updated=await tx.reservation.update({where:{id:row.id},data});
    await tx.item.update({where:{id:row.itemId},data:{version:{increment:1}}});
    await tx.auditEvent.create({data:{objectType:'Item',objectId:row.itemId,branchId:row.branchId,actorId:actor.id,requestId,action:'RESERVATION_'+(action==='IDENTIFY'?'IDENTIFIED':'EXTENDED'),changes:{reservation:dto(updated),previous:dto(row),reason:input.reason}}});
    return ok(dto(updated));
  });
  return action==='IDENTIFY'?withCode(outcome,security):outcome;
});

// Recover only for the employee who actually issued the code. A read-only list
// never includes it, and recovery is CSRF-protected and audited.
export async function codeIssuer(tx, row) {
  const identified=await tx.auditEvent.findFirst({where:{objectType:'Item',objectId:row.itemId,action:'RESERVATION_IDENTIFIED',changes:{path:['reservation','id'],equals:row.id}},select:{actorId:true}});
  return identified ? identified.actorId : row.createdById;
}
export const recoverReservationCode=(db,session,id,requestId,security)=>inventoryTransaction(db,session,async(tx,actor)=>{
  const ref=await tx.reservation.findFirst({where:{id,...itemScope(actor)},select:{itemId:true}});if(!ref)reject(404);
  await scopedItem(tx,actor,ref.itemId,true);
  const row=await tx.reservation.findUniqueOrThrow({where:{id}}), time=await now(tx);
  if(row.origin!=='EMPLOYEE'||await codeIssuer(tx,row)!==actor.id)reject(403);
  const code=reservationCode(security,id);
  if(row.status!=='ACTIVE'||row.expiresAt<=time||!row.codeDigest||!equal(row.codeDigest,codeDigest(security,id,code)))return denied('Код недоступен.');
  await tx.auditEvent.create({data:{objectType:'Item',objectId:row.itemId,branchId:row.branchId,actorId:actor.id,requestId,action:'RESERVATION_CODE_RECOVERED',changes:{reservation:dto(row)}}});
  return ok({...dto(row),confirmationCode:code});
});
