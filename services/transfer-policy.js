export const openTransferStatuses = ['REQUESTED','READY','IN_TRANSIT','RETURNING'];
export const openTransfer = {status:{in:openTransferStatuses}};
export const noOpenTransfer = {transfers:{none:openTransfer}};
export const transferSelection = {where:openTransfer,select:{id:true,status:true,sourceBranchId:true,destinationBranchId:true,expectedArrivalAt:true},take:1};
export const purposes = ['STOCK','FITTING','PICKUP','PURCHASE','CONSOLIDATION','OTHER'];
export const issues = ['DELAY','MISMATCH','DAMAGE','WRONG_BRANCH','MISSING','OTHER'];
export const transferStatuses = [...openTransferStatuses,'RECEIVED','CANCELLED','RETURNED'];
export const roleAllows = (role, side, command) => {
  const elevated = role==='OWNER'||role==='MANAGER';
  if (!elevated && role!=='STAFF') return false;
  if (['confirm','dispatch'].includes(command)) return (command==='dispatch'||elevated) && ['source','both'].includes(side);
  if (command==='receive') return ['destination','both'].includes(side);
  if (command==='receive-return') return ['source','both'].includes(side);
  return side!=='none' && (command==='issue'||elevated);
};
export const nextStatuses = {confirm:['REQUESTED','READY'],dispatch:['READY','IN_TRANSIT'],receive:['IN_TRANSIT','RECEIVED'],return:['IN_TRANSIT','RETURNING'],'receive-return':['RETURNING','RETURNED']};
export const canCommand = (row,command) => {
  if (!openTransferStatuses.includes(row.status)) return false;
  if (command==='cancel') return ['REQUESTED','READY'].includes(row.status);
  if (command==='dispatch') return row.status==='READY'&&!row.issue;
  if (['receive','receive-return'].includes(command)) return row.status===nextStatuses[command][0]&&(!row.issue||['DELAY','DAMAGE'].includes(row.issue));
  if (command==='resolve-issue') return !!row.issue;
  if (nextStatuses[command]) return row.status===nextStatuses[command][0];
  return ['issue','reschedule'].includes(command);
};
export const transferDto = row => JSON.parse(JSON.stringify(row, (_k,v)=>typeof v==='bigint'?v.toString():v));
export async function auditTransfer(tx,row,actorId,requestId,action,previous=null,reason=null,reservationBefore=null, cancellationContext=null){
  const r= row.reservationId ? await tx.reservation.findUnique({where:{id:row.reservationId},select:{id:true,itemId:true,branchId:true,status:true,purpose:true,paymentState:true,expiresAt:true,createdAt:true,releasedAt:true,reservedPriceKopecks:true,extensionCount:true}}):null;
  const changes=transferDto({transfer:row,previous,reason,...(cancellationContext?{cancellationContext}:{})});
  await tx.auditEvent.create({data:{objectType:'Transfer',objectId:row.id,branchId:row.sourceBranchId,actorId,requestId,action,changes}});
  await tx.auditEvent.create({data:{objectType:'Item',objectId:row.itemId,branchId:row.status==='RECEIVED'?row.destinationBranchId:row.sourceBranchId,actorId,requestId,action,changes}});
  if(r&&reservationBefore&&(+r.expiresAt!==+reservationBefore.expiresAt||r.branchId!==reservationBefore.branchId))await tx.auditEvent.create({data:{objectType:'Item',objectId:row.itemId,branchId:r.branchId,actorId,requestId,action:'RESERVATION_TRANSFER_UPDATED',changes:transferDto({reservation:r,previous:{expiresAt:reservationBefore.expiresAt,branchId:reservationBefore.branchId},transferId:row.id})}});
}
