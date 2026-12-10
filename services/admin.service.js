import { accessibleBranches, staffRoles } from '../middleware/roles.js';

const branchSelect = { id: true, code: true, name: true, city: true, address: true };
export async function currentEmployee(db, session) {
  if (!session?.userId || session.scope !== 'ADMIN') return null;
  const employee = await db.employee.findFirst({ where: { userId: session.userId, active: true, deletedAt: null,
    role: { in: staffRoles }, user: { status: 'ACTIVE' } },
    select: { id: true, role: true, user: { select: { email: true } } } });
  if (!employee) await db.session.updateMany({ where: { id: session.id, scope: 'ADMIN', revokedAt: null }, data: { revokedAt: new Date() } });
  return employee;
}
export function adminService(db) {
  return {
    me: employee => ({ email: employee.user.email, role: employee.role }),
    async branches(employee) {
      return { branches: await db.branch.findMany({ where: accessibleBranches(employee), select: branchSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] }) };
    },
  };
}
