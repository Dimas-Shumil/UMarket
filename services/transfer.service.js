import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { lockItem, operation, now, denied, ok, expireLocked } from './reservation.service.js';
import { lockLogisticsOrder, refreshLogisticsAfterTransfer,loadLogisticsOrder } from './order-logistics.service.js';
import { queueOrderMail,queueLogisticsMail } from './order-notification.service.js';
import { logisticsView } from './order-logistics-policy.js';
import { releaseOrderGroup,recordOrderIssue } from './order.service.js';
import { lockedSettings } from './trade-settings.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { openTransfer, roleAllows, canCommand, nextStatuses, transferDto, auditTransfer } from './transfer-policy.js';
export async function branchSide(tx,actor,source,destination){
  if(actor.role==='OWNER')return 'both';
  if(!['MANAGER','STAFF'].includes(actor.role))return 'none';
  const rows=await tx.employeeBranch.findMany({where:{employeeId:actor.id,branchId:{in:[source,destination].filter(Boolean)},branch:{active:true}},select:{branchId:true}});
  const a=rows.some(x=>x.branchId===source),b=rows.some(x=>x.branchId===destination);
  return a&&b?'both':a?'source':b?'destination':'none';
}
async function activeBranches(tx,a,b){
  if(a===b||!a||!b)return false;
  const rows=await tx.$queryRaw`SELECT id FROM "Branch" WHERE id IN (${a}::uuid,${b}::uuid) AND active ORDER BY id FOR SHARE`;
  return rows.length===2;
}
const activeHold=async(tx,itemId)=>{await tx.$queryRaw`SELECT id FROM "Reservation" WHERE "itemId"=${itemId}::uuid AND status='ACTIVE' FOR UPDATE`;return tx.reservation.findFirst({where:{itemId,status:'ACTIVE'}});};
const safeHold=(r,time)=>!r||(canReleaseReservation(r.paymentState)&&r.expiresAt>time);
export async function createTransferInTransaction(tx,actor,input,requestId,fittingId=null){
  const {operationId,...payload}=input;
  await lockItem(tx,input.itemId);
  const item=await tx.item.findUnique({where:{id:input.itemId},include:{product:true}});
  if(!item)reject(404);
  // Replays must be checked against the original route, not a moved Item's current branch.
  const prior=await tx.reservationOperation.findUnique({where:{id:operationId}});
  const route=prior?.actorId===actor.id&&prior.input?.action==='TRANSFER_CREATE'&&prior.outcome?.result?.sourceBranchId;
  const side=await branchSide(tx,actor,route||item.branchId,input.destinationBranchId);
  if(side==='none')reject(404);
  return operation(tx,actor,operationId,{action:'TRANSFER_CREATE',...payload},async()=>{
    const time=await now(tx),expected=new Date(input.expectedArrivalAt),hold=await activeHold(tx,item.id);
    if(item.status!=='AT_BRANCH'||item.version!==input.version||item.product.status==='ARCHIVED'||await tx.transfer.findFirst({where:{itemId:item.id,...openTransfer},select:{id:true}}))return denied('Экземпляр недоступен или изменился.');
    if(!await activeBranches(tx,item.branchId,input.destinationBranchId))return denied('Выберите другой активный филиал.');
    if(expected<=time)return denied('Планируемое прибытие должно быть в будущем.');
    if(hold&&(actor.role==='STAFF'||side==='destination'))reject(403);
    if(hold?.origin==='FITTING'&&(!fittingId||!await tx.fittingRequest.findFirst({where:{id:fittingId,reservationId:hold.id,status:'CONFIRMED',destinationBranchId:input.destinationBranchId,cancellationRequestedAt:null}})))return denied('Резерв управляется примеркой.');
    if(hold?.origin==='ORDER')return denied('Резерв управляется заказом.');
    if(!safeHold(hold,time))return denied('Резерв просрочен или оплата блокирует перемещение.');
    if(hold&&(input.purpose!==hold.purpose&&!(hold.purpose==='PURCHASE'&&input.purpose==='CONSOLIDATION')))return denied('Назначение не соответствует резерву.');
    const settings=await lockedSettings(tx,'reservations');
    const row=await tx.transfer.create({data:{itemId:item.id,sourceBranchId:item.branchId,destinationBranchId:input.destinationBranchId,reservationId:hold?.id??null,fittingRequestId:fittingId,purpose:input.purpose,reason:input.reason,comment:input.comment||null,createdById:actor.id,createdAt:time,expectedArrivalAt:expected,originalReservationExpiresAt:hold?.expiresAt??null,postArrivalHoldHours:settings.transferArrivalHours,reservationPolicyVersion:settings.version}});
    await auditTransfer(tx,row,actor.id,requestId,'TRANSFER_CREATED',null,input.reason,hold);
    return {status:201,result:transferDto(row)};
  });
}
export async function changeTransferInTransaction(tx,actor,id,command,input,requestId,security){
  const reference=await tx.transfer.findUnique({where:{id},select:{itemId:true,sourceBranchId:true,destinationBranchId:true,orderItem:{select:{orderId:true}}}});
  if(!reference)reject(404);
  if(reference.orderItem)await lockLogisticsOrder(tx,reference.orderItem.orderId);else await lockItem(tx,reference.itemId);
  const row=await tx.transfer.findUniqueOrThrow({where:{id}});
  const side=await branchSide(tx,actor,row.sourceBranchId,row.destinationBranchId);
  if(side==='none')reject(404);
  if(!roleAllows(actor.role,side,command))reject(403);
  const {operationId,...payload}=input;
  return operation(tx,actor,operationId,{action:'TRANSFER_'+command.toUpperCase().replaceAll('-','_'),transferId:id,...payload},async()=>{
    if(row.version!==input.version||!canCommand(row,command))return denied('Перемещение изменилось или действие недоступно.');
    const time=await now(tx),hold=await activeHold(tx,row.itemId);
    if(reference.orderItem){const g=await tx.orderLogistics.findUniqueOrThrow({where:{id:row.orderLogisticsId},include:{order:true}});if(['confirm','dispatch'].includes(command)&&(g.cancellationRequestedAt||g.order.reserveUntil<=time))return denied('Отмена или истечение резерва блокирует отправку.');}
    if(row.fittingRequestId&&['confirm','dispatch'].includes(command)){const f=await tx.fittingRequest.findUniqueOrThrow({where:{id:row.fittingRequestId}});if(f.cancellationRequestedAt||f.issue||!hold||hold.expiresAt<=time)return denied('Примерка блокирует отправку.');}
    if(!await activeBranches(tx,row.sourceBranchId,row.destinationBranchId))return denied('Один из филиалов неактивен.');
    if(['confirm','dispatch'].includes(command)&&hold&&!canReleaseReservation(hold.paymentState))return denied('Оплата блокирует отправление.');
    if(['receive','receive-return'].includes(command)){const stock=await tx.item.findUniqueOrThrow({where:{id:row.itemId},select:{sku:true,uin:true}});if(stock.sku!==input.sku||(stock.uin??null)!==input.uin)return denied('Артикул или УИН не совпадает. Зафиксируйте проблему.');}
    if(['receive','receive-return'].includes(command)&&row.issue==='DAMAGE'&&!input.damaged)return denied('Повреждённое изделие принимается на проверку.');
    const data={version:{increment:1}};
    if(nextStatuses[command])data.status=nextStatuses[command][1];
    if(command==='confirm')Object.assign(data,{confirmedAt:time,confirmedById:actor.id});
    if(command==='dispatch')Object.assign(data,{dispatchedAt:time,dispatchedById:actor.id});
    if(command==='receive'||command==='receive-return')Object.assign(data,{receivedAt:time,receivedById:actor.id,damaged:input.damaged});
    if(command==='cancel')Object.assign(data,{status:'CANCELLED',cancelledAt:time,cancelledById:actor.id});
    if(command==='return')Object.assign(data,{returnAt:time,returnById:actor.id});
    if(command==='reschedule'||command==='return'){
      const expected=new Date(input.expectedArrivalAt);if(expected<=time)return denied('Укажите будущее время прибытия.');data.expectedArrivalAt=expected;
    }
    if(command==='issue')Object.assign(data,{issue:input.issue,issueComment:input.reason});
    if(command==='resolve-issue')Object.assign(data,{issue:null,issueComment:null});
    const updated=await tx.transfer.update({where:{id},data});
    await auditTransfer(tx,updated,actor.id,requestId,'TRANSFER_'+command.toUpperCase().replaceAll('-','_'),row,input.reason??null,hold);
    if(reference.orderItem){
      const oid=reference.orderItem.orderId;
      if(updated.damaged)await recordOrderIssue(tx,oid,'ITEM_'+row.itemId,'Повреждение при перемещении',actor.id);
      const current=await loadLogisticsOrder(tx,oid);
      if(current.logistics.cancellationRequestedAt&&!current.logistics.transfers.some(t=>openTransfer.status.in.includes(t.status))&&current.items.every(l=>canReleaseReservation(l.reservation.paymentState)&&l.reservation.status==='ACTIVE')){const cancelled=await releaseOrderGroup(tx,current,current.items.map(l=>l.reservation),{time,reason:current.logistics.cancellationReason,requestId,actorId:actor.id});await queueOrderMail(tx,cancelled,'ORDER_CANCELLED',security);}
      else {await refreshLogisticsAfterTransfer(tx,oid,updated,command,actor,requestId);const result=await loadLogisticsOrder(tx,oid);if(command==='dispatch')await queueLogisticsMail(tx,result,'ORDER_TRANSFER_STARTED',updated.id,security,{transferId:updated.id});if(command==='receive'&&logisticsView(result,time)?.status==='ASSEMBLED'){for(const kind of ['ORDER_ASSEMBLED','ORDER_ASSEMBLED_STAFF'])await queueLogisticsMail(tx,result,kind,`${result.logistics.id}:${result.logistics.version}`,security,{planVersion:result.logistics.version});}if(command==='issue'||updated.damaged)await queueLogisticsMail(tx,result,'ORDER_LOGISTICS_ISSUE',input.operationId,security,{transferId:updated.id});}
    }
    if(row.fittingRequestId){const {fittingAfterTransfer}=await import('./fitting.service.js');await fittingAfterTransfer(tx,updated,command,actor,requestId,security);}
    if(command==='cancel'&&hold&&!reference.orderItem&&!row.fittingRequestId){const current=await tx.reservation.findUniqueOrThrow({where:{id:hold.id}});await expireLocked(tx,current,actor.id,requestId);}
    return ok(transferDto(updated));
  });
}
export const createTransfer=(db,session,input,requestId)=>inventoryTransaction(db,session,(tx,actor)=>createTransferInTransaction(tx,actor,input,requestId));
export const changeTransfer=(db,session,id,command,input,requestId,security)=>inventoryTransaction(db,session,(tx,actor)=>changeTransferInTransaction(tx,actor,id,command,input,requestId,security));
