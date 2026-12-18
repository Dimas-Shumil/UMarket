import { lockedSettings } from './trade-settings.service.js';
import { lockItem,now,record,denied } from './reservation.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { auditTransfer,openTransfer } from './transfer-policy.js';
import { canManage,currentPrice } from './order-admin-policy.js';
import { jsonSafe } from './order-policy.js';
import { destinationFor,shipmentGroups,holdDeadline,recipientSnapshot,priceVersion,MAX_KOPECKS } from './order-logistics-policy.js';
export const logisticsInclude={transfers:{orderBy:[{createdAt:'asc'},{id:'asc'}]},quotes:{orderBy:{version:'desc'},take:1,include:{consent:true,shipments:{include:{items:true}}}}};
const ok=()=>({status:200,result:{ok:true}});
export async function lockLogisticsOrder(tx,id){const lines=await tx.orderItem.findMany({where:{orderId:id},select:{itemId:true},orderBy:{itemId:'asc'}});for(const l of lines)await lockItem(tx,l.itemId);await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;}
export const loadLogisticsOrder=(tx,id)=>tx.order.findUniqueOrThrow({where:{id},include:{addressRevisions:{orderBy:{version:'desc'},take:1},logistics:{include:logisticsInclude},issues:true,items:{orderBy:{itemId:'asc'},include:{item:{include:{branch:true,product:{select:{status:true,isDemo:true,slug:true}},transfers:{where:openTransfer}}},reservation:true,adjustments:{orderBy:{orderVersion:'desc'},take:1}}}}});
const validHold=l=>l.reservation.status==='ACTIVE'&&l.reservation.phase==='CONFIRMED'&&l.reservation.origin==='ORDER'&&canReleaseReservation(l.reservation.paymentState)&&l.item.branchId===l.reservation.branchId;
export async function bumpLogisticsOrder(tx,row,actorId,requestId,action,changes={}){
 const updated=await tx.order.update({where:{id:row.id},data:{version:{increment:1}}});
 await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,actorId,requestId,action:'ORDER_'+action,changes:jsonSafe({status:updated.status,version:updated.version,...changes})}});return updated;
}
// Caller holds ALL Item locks and Order lock. A revision authorizes only this exact old/new pair.
export async function reviseHold(tx,row,until,actorId,reason,requestId,settings){
 if(+until===+row.reserveUntil)return bumpLogisticsOrder(tx,row,actorId,requestId,'LOGISTICS_CHANGED',{reason});
 if(row.status!=='CONFIRMED'||!row.reserveUntil||row.items.some(l=>!validHold(l)))throw new Error('Invalid grouped logistics hold');
 await tx.orderHoldRevision.create({data:{orderId:row.id,employeeId:actorId,orderVersion:row.version+1,previousUntil:row.reserveUntil,nextUntil:until,reason,settingsVersion:settings.version}});
 for(const l of row.items){const h=await tx.reservation.update({where:{id:l.reservationId},data:{expiresAt:until}});await record(tx,h,'RESERVATION_LOGISTICS_EXTENDED',actorId,requestId);}
 const updated=await tx.order.update({where:{id:row.id},data:{reserveUntil:until,version:{increment:1}}});
 await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,actorId,requestId,action:'ORDER_LOGISTICS_HOLD',changes:jsonSafe({status:updated.status,version:updated.version,reason,previousUntil:row.reserveUntil,nextUntil:until})}});return updated;
}
export async function createLogisticsPlan(tx,row,actor,ids,input,requestId){
 if(row.status!=='CONFIRMED'||row.issues.some(i=>!i.resolvedAt)||row.logistics?.cancellationRequestedAt||row.items.some(l=>!validHold(l)||l.item.status!=='AT_BRANCH'||l.item.transfers.length))return denied('Заказ не готов к созданию плана.');
 const time=await now(tx);if(row.reserveUntil<=time)return denied('Срок резерва истёк.');
 const {mode,branchId,expectedArrivalAt}=input,target=destinationFor(row,mode,branchId);
 if(row.fulfillmentMethod==='PICKUP'){if(!target||!canManage(actor,ids,row))return denied('Выберите филиал получения.');}
 else if((!row.logistics&&actor.role!=='OWNER')||mode==='PICKUP'||(row.requestedDeliveryMode&&mode!==row.requestedDeliveryMode)||(mode==='CONSOLIDATED_SHIPPING'&&!target))return denied('План доставки назначает владелец.');
 const coordinator=row.fulfillmentMethod==='PICKUP'?row.pickupBranchId:branchId;
 const reroute=!!row.logistics&&(row.logistics.coordinatorBranchId!==coordinator||row.logistics.consolidationBranchId!==target);
 if(row.logistics&&row.logistics.mode!==mode)return denied('Способ доставки нельзя изменить без нового согласования с покупателем.');
 if(reroute&&(actor.role!=='OWNER'||row.fulfillmentMethod!=='SHIPPING'||!input.reason))return denied('Изменение филиала сборки выполняет владелец с указанием причины.');
 const branches=[...new Set([coordinator,...row.items.map(l=>l.item.branchId),...(target?[target]:[])])].sort();
 // The global inventory lock is already held, lock branch rows as well to block deactivation.
 for(const id of branches){const found=await tx.$queryRaw`SELECT id FROM "Branch" WHERE id=${id}::uuid AND active FOR SHARE`;if(!found.length)return denied('Филиал неактивен.');}
 const moves=target?row.items.filter(l=>l.item.branchId!==target):[],expected=expectedArrivalAt?new Date(expectedArrivalAt):null;
 if(moves.length&&(!expected||expected<=time))return denied('Укажите будущий срок прибытия.');
 const settings=await lockedSettings(tx,'reservations');
 if(row.logistics&&!moves.length&&!reroute)return denied('Все необходимые изделия уже в филиале.');
 if(reroute)await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,actorId:actor.id,requestId,action:'ORDER_LOGISTICS_REROUTED',changes:{planId:row.logistics.id,fromVersion:row.logistics.version,toVersion:row.logistics.version+1,previousCoordinator:row.logistics.coordinatorBranchId,nextCoordinator:coordinator,previousDestination:row.logistics.consolidationBranchId,nextDestination:target,reason:input.reason}}});
 const plan=row.logistics?await tx.orderLogistics.update({where:{id:row.logistics.id},data:{version:{increment:1},...(reroute&&{coordinatorBranchId:coordinator,consolidationBranchId:target})}}):await tx.orderLogistics.create({data:{orderId:row.id,mode,coordinatorBranchId:coordinator,consolidationBranchId:target,responsibleEmployeeId:actor.id}});
 for(const l of moves){const h=l.reservation,t=await tx.transfer.create({data:{itemId:l.itemId,orderItemId:l.id,orderLogisticsId:plan.id,reservationId:h.id,sourceBranchId:l.item.branchId,destinationBranchId:target,purpose:h.purpose,reason:'Сборка заказа '+row.number,createdById:actor.id,createdAt:time,expectedArrivalAt:expected,originalReservationExpiresAt:h.expiresAt,postArrivalHoldHours:settings.transferArrivalHours,reservationPolicyVersion:settings.version}});await auditTransfer(tx,t,actor.id,requestId,'TRANSFER_CREATED',null,t.reason,h);}
 if(moves.length)await reviseHold(tx,row,new Date(Math.max(+row.reserveUntil,+expected+settings.transferArrivalHours*3600000)),actor.id,'Утверждение плана сборки',requestId,settings);
 else await bumpLogisticsOrder(tx,row,actor.id,requestId,'LOGISTICS_PLANNED',{mode});
 return ok();
}
export async function extendLogisticsHold(tx,row,actor,input,requestId){
 if(row.status!=='CONFIRMED'||!row.logistics||row.logistics.cancellationRequestedAt||row.items.some(l=>!validHold(l)))return denied('Продление недоступно.');
 const time=await now(tx),until=new Date(Math.max(+time,+row.reserveUntil)+input.hours*3600000);await reviseHold(tx,row,until,actor.id,input.reason,requestId,await lockedSettings(tx,'reservations'));return ok();
}
export async function refreshLogisticsAfterTransfer(tx,orderId,transfer,command,actor,requestId){
 const row=await loadLogisticsOrder(tx,orderId),plan=row.logistics,time=await now(tx);
 if(!plan||row.status!=='CONFIRMED')throw new Error('Missing active logistics plan');
 if(plan.cancellationRequestedAt)return bumpLogisticsOrder(tx,row,actor.id,requestId,'LOGISTICS_CHANGED',{transferId:transfer.id,command});
 if(['reschedule','return','receive-return','cancel'].includes(command))await tx.orderLogistics.update({where:{id:plan.id},data:{version:{increment:1}}});
 const settings=await lockedSettings(tx,'reservations');
 const ready=row.items.every(l=>l.item.status==='AT_BRANCH'&&l.item.branchId===plan.consolidationBranchId);
 if(['receive','reschedule','return','receive-return'].includes(command)&&!transfer.damaged){let until=holdDeadline(plan.transfers,time,settings.transferArrivalHours,ready);if(command==='receive'&&!ready)return bumpLogisticsOrder(tx,row,actor.id,requestId,'LOGISTICS_CHANGED',{transferId:transfer.id,command});if(until){if(!ready)until=new Date(Math.max(+until,+row.reserveUntil));return reviseHold(tx,row,until,actor.id,'Перемещение '+transfer.id+': '+command,requestId,settings);}}
 return bumpLogisticsOrder(tx,row,actor.id,requestId,'LOGISTICS_CHANGED',{transferId:transfer.id,command});
}
export async function createDeliveryQuote(tx,row,actor,input,requestId){
 const plan=row.logistics,time=await now(tx);
 if(!plan||plan.mode==='PICKUP'||plan.cancellationRequestedAt||row.status!=='CONFIRMED'||row.reserveUntil<=time||row.issues.some(i=>!i.resolvedAt)||row.items.some(l=>!validHold(l)))return denied('Расчёт недоступен.');
 const settings=await lockedSettings(tx,'delivery'),groups=shipmentGroups(row,plan),costs=input.shipments;
 if(costs.some(s=>!settings.carriers.includes(s.carrierName)))return denied('Перевозчик не утверждён в настройках доставки.');
 if(costs.length!==groups.size||new Set(costs.map(s=>s.branchId)).size!==groups.size||costs.some(s=>!groups.has(s.branchId)||new Date(s.expectedDeliveryFrom)<=time||new Date(s.expectedDeliveryTo)<new Date(s.expectedDeliveryFrom)))return denied('Укажите условия каждого отправления.');
 const delivery=costs.reduce((n,s)=>n+BigInt(s.deliveryKopecks),0n),agreed=row.agreedItemsKopecks??row.itemsTotalKopecks;
 if(delivery+agreed>MAX_KOPECKS)return denied('Сумма превышает допустимый предел.');
 const q=await tx.deliveryQuote.create({data:{logisticsId:plan.id,employeeId:actor.id,version:(plan.quotes[0]?.version??0)+1,planVersion:plan.version,priceVersion:priceVersion(row),addressVersion:row.addressRevisions?.[0]?.version??0,settingsVersion:settings.version,originalItemsKopecks:row.itemsTotalKopecks,agreedItemsKopecks:agreed,deliveryKopecks:delivery,totalKopecks:agreed+delivery,recipientSnapshot:recipientSnapshot(row),createdAt:time,expiresAt:new Date(Math.min(+row.reserveUntil,+time+settings.quoteValidHours*3600000))}});
 for(const s of costs){const lines=groups.get(s.branchId);await tx.shipment.create({data:{quoteId:q.id,sourceBranchId:s.branchId,carrierName:s.carrierName,shippingMethod:s.shippingMethod,deliveryKopecks:BigInt(s.deliveryKopecks),insuredValueKopecks:lines.reduce((n,l)=>n+currentPrice(l),0n),declaredValueKopecks:lines.reduce((n,l)=>n+currentPrice(l),0n),expectedDeliveryFrom:new Date(s.expectedDeliveryFrom),expectedDeliveryTo:new Date(s.expectedDeliveryTo),items:{create:lines.map(l=>({orderItemId:l.id}))}}});}
 await bumpLogisticsOrder(tx,row,actor.id,requestId,'DELIVERY_QUOTE',{quoteId:q.id,versionQuote:q.version});return ok();
}
// No payment can be faked, no external shipment dispatch API is exposed in 08.3.
export async function requestLogisticsCancellation(tx,row,actorId,reason,requestId){
 const plan=await tx.orderLogistics.findUnique({where:{orderId:row.id}});if(!plan)return false;
 const open=await tx.transfer.count({where:{orderLogisticsId:plan.id,...openTransfer}});if(!open)return false;
 if(!plan.cancellationRequestedAt){await tx.orderLogistics.update({where:{id:plan.id},data:{cancellationRequestedAt:await now(tx),cancellationReason:reason,version:{increment:1}}});await bumpLogisticsOrder(tx,row,actorId,requestId,'LOGISTICS_CANCELLATION_REQUESTED',{reason});}
 if(actorId){const time=await now(tx),rows=await tx.transfer.findMany({where:{orderLogisticsId:plan.id,status:{in:['REQUESTED','READY']}},orderBy:{itemId:'asc'}});for(const t of rows){const h=await tx.reservation.findUniqueOrThrow({where:{id:t.reservationId}}),updated=await tx.transfer.update({where:{id:t.id},data:{status:'CANCELLED',cancelledAt:time,cancelledById:actorId,version:{increment:1}}});await auditTransfer(tx,updated,actorId,requestId,'TRANSFER_CANCEL',t,'Отмена заказа',h);}}
 return true;
}
