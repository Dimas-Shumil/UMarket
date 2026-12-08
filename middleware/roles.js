// Branch policy shared by all administrative reads. Never trust a client role or branch ID.
export const staffRoles = ['OWNER', 'MANAGER', 'STAFF'];
export function accessibleBranches(employee) {
  return { active: true, ...(employee.role === 'OWNER' ? {} : {
    assignments: { some: { employeeId: employee.id } },
  }) };
}
