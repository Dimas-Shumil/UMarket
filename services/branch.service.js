import { accessibleBranches } from '../middleware/roles.js';
import { ownerTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';

const supportedServices = ['PICKUP', 'FITTING'];
const contactKinds = ['phone', 'email'];
const groupFields = {
  services: { where: { code: { in: supportedServices } }, select: { code: true }, orderBy: { code: 'asc' } },
  contacts: { where: { kind: { in: contactKinds } }, select: { kind: true, value: true }, orderBy: [{ kind: 'asc' }, { value: 'asc' }] },
  hours: { select: { weekday: true, opensAt: true, closesAt: true }, orderBy: [{ weekday: 'asc' }, { opensAt: 'asc' }] },
};
const directoryFields = { publicSlug: true, name: true, city: true, address: true, timezone: true, description: true,
  latitude: true, longitude: true, ...groupFields };
const adminFields = { ...directoryFields, id: true, code: true, active: true, sortOrder: true };
const ordering = [{ sortOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }];
const openStatuses = ['AT_BRANCH','DRAFT','INSPECTION','IN_TRANSIT'];

function format(row) {
  return { ...row, services: row.services.map(s => s.code), hours: row.hours.map(h => ({
    weekday: h.weekday, opensAt: h.opensAt.toISOString().slice(11,16), closesAt: h.closesAt.toISOString().slice(11,16),
  })) };
}
export async function publicBranches(db, service) {
  const rows = await db.branch.findMany({ where: { active: true, ...(service && { services: { some: { code: service } } }) },
    select: directoryFields, orderBy: ordering });
  return { branches: rows.map(row => {
    const { publicSlug, ...fields } = format(row);
    return { id: publicSlug, ...fields };
  }) };
}
export async function branchList(db, employee, { q, status, page, limit }) {
  if (employee.role !== 'OWNER' && status !== 'active') reject(403);
  const scope = employee.role === 'OWNER' ? (status === 'all' ? {} : { active: status === 'active' }) : accessibleBranches(employee);
  const where = { ...scope, ...(q && { OR: ['name','address'].map(key => ({ [key]: { contains: q, mode: 'insensitive' } })) }) };
  const [total, branches] = await db.$transaction([
    db.branch.count({ where }), db.branch.findMany({ where, orderBy: ordering, skip: (page-1)*limit, take: limit,
      select: { id:true, name:true, city:true, address:true, active:true, services:groupFields.services } }),
  ], { isolationLevel:'RepeatableRead' });
  return { total, page, limit, branches: branches.map(b => ({ ...b, services:b.services.map(s => s.code) })) };
}

async function detail(tx, employee, id) {
  const owner = employee.role === 'OWNER';
  const record = await tx.branch.findFirst({ where: { id, ...(!owner && accessibleBranches(employee)) },
    select: { ...adminFields, ...(owner && { createdAt:true, updatedAt:true, version:true, usage:true,
      _count:{ select:{ media:true, auditEvents:true, pickupOrders:true, orderItems:true, sourceFittings:true, destinationFittings:true, preferredConsultations:true, assignedConsultations:true } },
      assignments:{ select:{ employee:{ select:{ id:true, firstName:true, lastName:true, role:true, user:{ select:{email:true} } } } } } }) } });
  if (!record) reject(404);
  if (!owner) return format(record);
  const { usage, _count, assignments, ...base } = record;
  const counts = await tx.item.groupBy({ by:['status'], where:{ branchId:id }, _count:{ _all:true } });
  const stock = Object.fromEntries(counts.map(x => [x.status, x._count._all]));
  const pendingTransfers=await tx.transfer.count({where:{status:{in:['REQUESTED','READY','IN_TRANSIT','RETURNING']},OR:[{sourceBranchId:id},{destinationBranchId:id}]}});
  const pendingStock = openStatuses.reduce((sum, status) => sum + (stock[status] || 0), 0);
  return { ...format(base), stock, pendingStock, pendingTransfers, employees:assignments.map(a => a.employee),
    hasHistory:Boolean(usage || pendingTransfers || _count.media || _count.auditEvents || _count.pickupOrders || _count.orderItems || _count.sourceFittings || _count.destinationFittings || _count.preferredConsultations || _count.assignedConsultations || counts.length || assignments.length) };
}
export const branchDetail = (db, employee, id) => db.$transaction(tx => detail(tx, employee, id), { isolationLevel:'RepeatableRead' });

function writeData(input, existing) {
  const { version, contacts, hours, services, ...data } = input;
  const replace = (rows, where) => ({ ...(existing && { deleteMany:where }), create:rows });
  if (contacts) data.contacts = replace(contacts, groupFields.contacts.where);
  if (services) data.services = replace(services.map(code => ({ code })), groupFields.services.where);
  if (hours) data.hours = replace(hours.map(h => ({ weekday:h.weekday,
    opensAt:new Date('1970-01-01T' + h.opensAt + ':00Z'), closesAt:new Date('1970-01-01T' + h.closesAt + ':00Z') })), {});
  return data;
}
export class BranchConflict extends Error {}
export function changeBranch(db, session, action, id, input, requestId) {
  return ownerTransaction(db, session, null, null, async (tx, actor) => {
    const log = (objectId, changes) => tx.auditEvent.create({ data:{ actorId:actor.id, objectType:'Branch',
      objectId, action:'BRANCH_' + action, requestId, changes } });
    if (action === 'CREATED') {
      const row = await tx.branch.create({ data:writeData(input, false) });
      await log(row.id, input);
      return detail(tx, actor, row.id);
    }
    const locked = await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${id}::uuid FOR UPDATE`;
    if (!locked.length) reject(404);
    const before = await detail(tx, actor, id);
    if (before.version !== input.version) throw new BranchConflict('Карточка изменилась. Откройте актуальную версию и сверьте изменения.');
    if (action === 'DELETED') {
      if (before.active || before.hasHistory) throw new BranchConflict('Удаление доступно для отключённой точки без истории.');
      await tx.branchContact.deleteMany({ where:{ branchId:id } });
      await tx.branchHours.deleteMany({ where:{ branchId:id } });
      await tx.branchService.deleteMany({ where:{ branchId:id } });
      await tx.branch.delete({ where:{ id } });
      await log(id, { code:before.code, version:before.version });
      return null;
    }
    const changes = {};
    let data;
    if (action === 'UPDATED') {
      const changed = {};
      for (const [field, value] of Object.entries(input)) {
        if (field === 'version') continue;
        const previous = before[field];
        if ((field === 'latitude' || field === 'longitude') && previous != null && Number(previous) === value) continue;
        if (JSON.stringify(value) === JSON.stringify(previous)) continue;
        changed[field] = value;
        changes[field] = { before:previous, after:value };
      }
      if (!Object.keys(changed).length) return before;
      if(changed.services&&!changed.services.includes('FITTING')&&await tx.fittingRequest.count({where:{destinationBranchId:id,status:{notIn:['COMPLETED','CANCELLED']}}}))throw new BranchConflict('Филиал обслуживает действующие примерки.');
      data = writeData(changed, true);
    } else {
      const active = action === 'ACTIVATED';
      if (before.active === active) throw new BranchConflict('Филиал уже в выбранном состоянии.');
      if(!active&&(await tx.fittingRequest.count({where:{status:{notIn:['COMPLETED','CANCELLED']},OR:[{sourceBranchId:id},{destinationBranchId:id}]}})||await tx.consultationRequest.count({where:{assignedBranchId:id,status:{notIn:['COMPLETED','CANCELLED']}}})))throw new BranchConflict('Филиал обслуживает действующие заявки.');
      if(!active && await tx.order.count({where:{status:{notIn:['COMPLETED','CANCELLED']},OR:[{pickupBranchId:id},{items:{some:{sourceBranchId:id}}}]}}))throw new BranchConflict('Филиал участвует в действующих заказах.');
      if(!active && before.pendingTransfers)throw new BranchConflict('Филиал участвует в незавершённых перемещениях.');
      if (!active && before.pendingStock) throw new BranchConflict('Остались незавершённые экземпляры: ' + before.pendingStock + '. Проверьте остатки в карточке.');
      if (!active && before.employees.length) {
        changes.removedEmployeeIds = before.employees.map(e => e.id);
        await tx.employeeBranch.deleteMany({ where:{ branchId:id } });
      }
      data = { active };
      changes.active = { before:before.active, after:active };
    }
    await tx.branch.update({ where:{ id }, data:{ ...data, version:{ increment:1 } } });
    // Decimal coordinates in the snapshot must be plain JSON for Prisma.
    await log(id, JSON.parse(JSON.stringify(changes)));
    return detail(tx, actor, id);
  });
}
