import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
const config = {
  reservations: { model: 'reservationSettings', table: 'ReservationSettings', fields: ['purchaseHours','fittingHours','pickupHours','transferArrivalHours','confirmationMinutes','maxPendingHours','deferredOrderHours','paidPickupDays','fittingMaxActive','fittingHorizonDays','fittingLateMinutes','fittingVisitMinutes','fittingExtensionHours'] },
  delivery: { model: 'deliverySettings', table: 'DeliverySettings', fields: ['carriers','quoteValidHours','preparationMinDays','preparationMaxDays'] },
  sales: { model: 'salesSettings', table: 'SalesSettings', fields: ['staffDiscountLimitBps','managerDiscountLimitBps'] }
};
export const readSettings = (db, kind) => db[config[kind].model].findUniqueOrThrow({ where: { id: 1 } });
export async function lockedSettings(tx, kind) {
  if (kind === 'sales') await tx.$queryRaw`SELECT id FROM "SalesSettings" WHERE id=1 FOR SHARE`;
  else if(kind==='delivery') await tx.$queryRaw`SELECT id FROM "DeliverySettings" WHERE id=1 FOR SHARE`;
  else await tx.$queryRaw`SELECT id FROM "ReservationSettings" WHERE id=1 FOR SHARE`;
  return readSettings(tx, kind);
}
export const changeSettings = (db, session, kind, input, requestId) => inventoryTransaction(db, session, async (tx, actor) => {
  if (actor.role !== 'OWNER') reject(403);
  const c = config[kind], previous = await readSettings(tx, kind);
  const values = Object.fromEntries(c.fields.map(k => [k, input[k]??previous[k]]));
  const changed = await tx[c.model].updateMany({ where: { id: 1, version: input.version }, data: { ...values, version: { increment: 1 }, updatedById: actor.id } });
  if (!changed.count) return { status: 409, message: 'Настройки изменились. Обновите страницу.' };
  const result = await readSettings(tx, kind);
  await tx.auditEvent.create({ data: { action: 'TRADE_SETTINGS_CHANGED', objectType: c.table, objectId: '1', actorId: actor.id, requestId,
    changes: { before: Object.fromEntries(c.fields.map(k=>[k,previous[k]])), after: values, version: result.version } } });
  return { status: 200, result };
});
