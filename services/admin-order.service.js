import { demoStock } from './commerce.service.js';
import { randomUUID } from 'node:crypto';
import { equal } from '../config/auth.js';
import { inventoryTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { lockItem,now,record,operation,denied } from './reservation.service.js';
import { releaseOrderGroup,recordOrderIssue } from './order.service.js';
import { pickupCode } from './order-access.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { lockedSettings } from './trade-settings.service.js';
import { discountLimit,saleBase } from './sales-policy.js';
import { commitLockedSale } from './offline-sale.service.js';
import { branchIds,loadAdminOrder } from './order-read.service.js';
import { canBranch,coordinates,canManage,terminalOrder,offlinePickup,currentPrice,orderDeadline,orderHoldHours } from './order-admin-policy.js';
import { jsonSafe } from './order-policy.js';
import { pricePreview } from './order-price.service.js';
import { createLogisticsPlan, extendLogisticsHold, createDeliveryQuote, requestLogisticsCancellation,loadLogisticsOrder } from './order-logistics.service.js';
import { queueOrderMail,queueLogisticsMail } from './order-notification.service.js';
const good=(result={ok:true})=>({status:200,result});
const available=l=>l.item.status==='AT_BRANCH'&&l.item.branch?.active&&l.item.product.status!=='ARCHIVED'&&l.item.branchId===l.reservation.branchId&&!l.item.transfers.length&&l.reservation.origin==='ORDER'&&l.reservation.status==='ACTIVE';
const safe=row=>row.items.every(l=>available(l)&&canReleaseReservation(l.reservation.paymentState));
const releasable=row=>row.items.every(l=>l.reservation.origin==='ORDER'&&l.reservation.status==='ACTIVE'&&!l.item.transfers.length&&canReleaseReservation(l.reservation.paymentState));
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const actorKey=(security,actor)=>security.digest('admin-order-owner-v1',actor.id);
const lockOperation=(tx,id)=>tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${id},801))`;
async function lockOrder(tx,id,actor,ids){const ref=await loadAdminOrder(tx,actor,id,ids);for(const l of ref.items)await lockItem(tx,l.itemId);await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;return loadAdminOrder(tx,actor,id,ids);}
const audit=(tx,row,actor,action,requestId,changes={},branchId=null)=>tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,actorId:actor.id,branchId,requestId,action:'ORDER_'+action,changes:jsonSafe({status:row.status,version:row.version,...changes})}});
const update=(tx,row,data)=>tx.order.update({where:{id:row.id},data:{...data,version:{increment:1}}});
function authority(actor,ids,row,action,input){if(['CONFIRM','REJECT'].includes(action)){const line=row.items.find(l=>l.id===input.lineId);if(!line||!canBranch(actor,ids,line.item.branchId))reject(404);return line;}if(['ADMIN_CANCEL','CONTACTS','LOGISTICS_PLAN','LOGISTICS_EXTEND','DELIVERY_QUOTE','ISSUE_RESOLVE'].includes(action)?!canManage(actor,ids,row):!coordinates(actor,ids,row))reject(403);return null;}

export async function quoteOrderPrice(db,session,id,input,security){return inventoryTransaction(db,session,async(tx,actor)=>{const ids=await branchIds(tx,actor),row=await lockOrder(tx,id,actor,ids);authority(actor,ids,row,'PRICE',input);if(terminalOrder(row.status)||row.status==='PENDING_CONFIRMATION'||row.issues.some(i=>!i.resolvedAt)||row.logistics?.cancellationRequestedAt||!safe(row)||orderDeadline(row)<=await now(tx))return denied('Заказ недоступен для корректировки.');const result=pricePreview(row,actor,await lockedSettings(tx,'sales'),input);if(!result)return denied('Недопустимая скидка или состав.');return good({...result,proof:security.digest('order-price-quote-v1',JSON.stringify([id,actor.id,result]))});});}
export async function adminOrderOperation(db,session,id,action,input,requestId,security){return inventoryTransaction(db,session,async(tx,actor)=>{
 const ids=await branchIds(tx,actor),key=actorKey(security,actor),hash=security.digest('admin-order-operation-v1',JSON.stringify([id,action,canonical(input)]));await lockOperation(tx,input.operationId);
 const row=await lockOrder(tx,id,actor,ids),line=authority(actor,ids,row,action,input);
 const prior=await tx.orderOperation.findUnique({where:{id:input.operationId}});if(prior){if(prior.ownerKey!==key||prior.action!==action||prior.orderId!==id||!equal(prior.fingerprint,hash))return denied('Идентификатор операции уже использован.');return prior.result;}
 const time=await now(tx);
 const finish=async(outcome)=>{await tx.orderOperation.create({data:{id:input.operationId,orderId:id,ownerKey:key,action,fingerprint:hash,resultCode:outcome.status,result:outcome}});return outcome;};
 if(row.payments?.length)return finish(denied('Предоплаченный заказ управляется отдельным контуром исполнения.'));
 if(action==='ADMIN_CANCEL'&&row.status==='CANCELLED')return finish(good());
 if(terminalOrder(row.status))return finish(denied('Заказ закрыт.'));
 if(row.version!==input.version)return finish(denied('Заказ изменился. Обновите страницу.'));
 if(action==='ISSUE_RESOLVE'){const issue=row.issues.find(i=>i.id===input.issueId&&!i.resolvedAt);if(!issue||issue.code.startsWith('ITEM_')||!safe(row))return finish(denied('Проблема не устранена или требует отдельной проверки.'));await tx.orderIssueResolution.create({data:{issueId:issue.id,employeeId:actor.id,reason:input.reason,createdAt:time}});await tx.orderIssue.update({where:{id:issue.id},data:{resolvedAt:time}});const updated=await update(tx,row,{});await audit(tx,updated,actor,'ISSUE_RESOLVED',requestId,{issueId:issue.id,reason:input.reason});return finish(good());}
 if(action==='LOGISTICS_PLAN'){const outcome=await createLogisticsPlan(tx,row,actor,ids,input,requestId);if(outcome.status===200){const current=await loadLogisticsOrder(tx,id);await queueLogisticsMail(tx,current,'ORDER_LOGISTICS_PLANNED',input.operationId,security,{planVersion:current.logistics.version});}return finish(outcome);}
 if(action==='LOGISTICS_EXTEND')return finish(await extendLogisticsHold(tx,row,actor,input,requestId));
 if(action==='DELIVERY_QUOTE'){const outcome=await createDeliveryQuote(tx,row,actor,input,requestId);if(outcome.status===200){const current=await loadLogisticsOrder(tx,id),quote=current.logistics.quotes[0];await queueLogisticsMail(tx,current,'ORDER_DELIVERY_QUOTE',quote.id,security,{quoteId:quote.id});}return finish(outcome);}
 if(action==='ADMIN_CANCEL'||action==='REJECT'){
   if(action==='REJECT'&&row.issues.some(i=>!i.resolvedAt&&i.code==='ITEM_'+line.itemId))return finish(denied('Проблема уже зафиксирована.'));
   if(action==='REJECT'){if(row.status==='PENDING_CONFIRMATION'&&!line.verification&&orderDeadline(row)>time)await tx.orderItemVerification.create({data:{orderItemId:line.id,employeeId:actor.id,branchId:line.item.branchId,available:false,reason:input.reason,createdAt:time}});await recordOrderIssue(tx,id,'ITEM_'+line.itemId,input.reason,actor.id);}
   if(action==='ADMIN_CANCEL'&&await requestLogisticsCancellation(tx,row,actor.id,'EMPLOYEE_CANCELLED',requestId)){const current=await loadLogisticsOrder(tx,id);if(releasable(current)){const updated=await releaseOrderGroup(tx,current,current.items.map(l=>l.reservation),{time:await now(tx),reason:current.logistics.cancellationReason,requestId,actorId:actor.id});await queueOrderMail(tx,updated,'ORDER_CANCELLED',security);}return finish(good());}
   if(!releasable(row)){await recordOrderIssue(tx,id,'RELEASE_BLOCKED','Небезопасное состояние оплаты или перемещения.',actor.id);const updated=await update(tx,row,{});await audit(tx,updated,actor,'RELEASE_BLOCKED',requestId,{reason:input.reason,lineId:line?.id},line?.item.branchId);return finish(denied('Освобождение заблокировано. Проблема сохранена.'));}
   const updated=await releaseOrderGroup(tx,row,row.items.map(l=>l.reservation),{time,reason:action==='REJECT'?input.cancelReason:'EMPLOYEE_CANCELLED',requestId,actorId:actor.id,quarantineItemId:action==='REJECT'?line.itemId:null});await audit(tx,updated,actor,action,requestId,{reason:input.reason,lineId:line?.id},line?.item.branchId);await queueOrderMail(tx,updated,'ORDER_CANCELLED',security);return finish(good());
 }
 if(row.logistics?.cancellationRequestedAt||orderDeadline(row)<=time||!safe(row)||row.issues.some(i=>!i.resolvedAt)||row.items.some(l=>l.reservation.expiresAt<=time||l.reservation.phase!==(row.status==='PENDING_CONFIRMATION'?'PENDING_CONFIRMATION':'CONFIRMED')))return finish(denied('Резерв истёк или заказ требует проверки.'));
 if(action==='CONFIRM'){
   if(row.status!=='PENDING_CONFIRMATION'||line.verification)return finish(denied('Позиция уже проверена или заказ изменился.'));
   await tx.orderItemVerification.create({data:{orderItemId:line.id,employeeId:actor.id,branchId:line.item.branchId,available:true,createdAt:time}});
   const all=row.items.every(l=>l.id===line.id||l.verification?.available);let data={};
   if(all){const settings=await lockedSettings(tx,'reservations'),until=new Date(+time+orderHoldHours(row,settings)*3600000);for(const l of row.items){const h=await tx.reservation.update({where:{id:l.reservationId},data:{phase:'CONFIRMED',confirmedAt:time,confirmedById:l.id===line.id?actor.id:l.verification.employeeId,expiresAt:until,policyVersion:settings.version}});await record(tx,h,'RESERVATION_CONFIRMED',h.confirmedById,requestId);}data={status:'CONFIRMED',confirmedAt:time,reserveUntil:until};}
   const updated=await update(tx,row,data);await audit(tx,updated,actor,'ITEM_CONFIRMED',requestId,{lineId:line.id},line.item.branchId);if(all){await audit(tx,updated,actor,'CONFIRMED',requestId);await queueOrderMail(tx,updated,'ORDER_CONFIRMED',security);}return finish(good());
 }
 if(action==='CONTACTS'){if(row.logistics&&row.status==='CONFIRMED')await tx.orderLogistics.update({where:{id:row.logistics.id},data:{version:{increment:1}}});const updated=await update(tx,row,{firstName:input.firstName,lastName:input.lastName||null,phone:input.phone,email:input.email});await audit(tx,updated,actor,'CONTACTS_CHANGED',requestId,{fields:['firstName','lastName','phone','email'],reason:input.reason,contactHistory:security.seal({before:{firstName:row.firstName,lastName:row.lastName,phone:row.phone,email:row.email},after:{firstName:input.firstName,lastName:input.lastName||null,phone:input.phone,email:input.email}})});return finish(good());}
 if(action==='PRICE'){
   if(row.status==='PENDING_CONFIRMATION')return finish(denied('Сначала подтвердите наличие.'));
   const settings=await lockedSettings(tx,'sales'),quote=pricePreview(row,actor,settings,input);if(!quote||!equal(input.proof,security.digest('order-price-quote-v1',JSON.stringify([id,actor.id,quote]))))return finish(denied('Расчёт изменился. Получите новый.'));
   for(const l of quote.lines)await tx.orderPriceAdjustment.create({data:{orderItemId:l.lineId,employeeId:actor.id,orderVersion:row.version+1,previousPriceKopecks:BigInt(l.previousPriceKopecks),catalogPriceKopecks:BigInt(l.catalogPriceKopecks),baseKopecks:BigInt(l.baseKopecks),newPriceKopecks:BigInt(l.newPriceKopecks),discountKopecks:BigInt(l.discountKopecks),reason:l.reason,settingsVersion:settings.version,discountLimitSnapshot:l.discountLimitSnapshot,createdAt:time}});
   const updated=await update(tx,row,{agreedItemsKopecks:BigInt(quote.totalKopecks)});await audit(tx,updated,actor,'PRICE_CHANGED',requestId,{totalKopecks:quote.totalKopecks,lines:quote.lines});return finish(good());
 }
 if(!offlinePickup(row))return finish(denied('Сценарий исполнения будет доступен после 08.3/09.'));
 if(action==='PROCESS'||action==='READY'){if(row.status!==(action==='PROCESS'?'CONFIRMED':'PROCESSING'))return finish(denied('Недопустимый переход.'));const updated=await update(tx,row,{status:action==='PROCESS'?'PROCESSING':'READY_FOR_PICKUP'});await audit(tx,updated,actor,action,requestId);if(action==='READY')await queueOrderMail(tx,updated,'ORDER_READY_FOR_PICKUP',security);return finish(good());}
 if(action!=='COMPLETE'||row.status!=='READY_FOR_PICKUP')return finish(denied('Заказ не готов к выдаче.'));
 if(row.blockedUntil&&row.blockedUntil>time)return finish(denied('Код временно заблокирован.'));
 if(!equal(input.confirmationCode,pickupCode(security,id))){const attempts=row.blockedUntil?1:row.failedAttempts+1;const updated=await update(tx,row,{failedAttempts:Math.min(5,attempts),blockedUntil:attempts>=5?new Date(+time+15*60000):null});await audit(tx,updated,actor,'PICKUP_CODE_REJECTED',requestId,{attempts:updated.failedAttempts});return finish(denied('Код не подтверждён.')) ;}
 const saleSettings=await lockedSettings(tx,'sales'),prepared=[];
 for(const l of row.items){const item=l.item;if(demoStock(item))return finish(denied('Демонстрационное изделие нельзя продать.'));const p=l.adjustments[0],base=saleBase(item.priceKopecks,l.unitPriceKopecks);if(item.priceKopecks<=0n||item.currency!=='RUB'||(p?(p.catalogPriceKopecks!==item.priceKopecks||p.baseKopecks!==base):base!==l.unitPriceKopecks))return finish(denied('Каталожная цена изменилась. Согласуйте новый расчёт.'));
 const total=currentPrice(l),discount=base-total;if(discount<0n||total<=0n)return finish(denied('Некорректная цена.'));prepared.push({l,item,base,total,discount,p});}
 const total=prepared.reduce((n,l)=>n+l.total,0n);if(total.toString()!==input.expectedTotalKopecks||input.paymentMethod!==(row.paymentMethod==='CASH'?'CASH':'CARD')||!input.paymentReceived)return finish(denied('Проверьте фактическую оплату и согласованную сумму.'));
 // Check all lines before any write. Every per-item sale has its own existing receipt.
 for(const {l,item,base,total,discount,p} of prepared){const opId=randomUUID();const outcome=await operation(tx,actor,opId,{action:'SALE',orderId:id,orderOperationId:input.operationId,itemId:item.id},()=>commitLockedSale(tx,actor,{item,reservation:l.reservation,operationId:opId,base,calculated:{total,discount},limit:p?p.discountLimitSnapshot:discountLimit(actor.role,saleSettings),settings:{version:p?.settingsVersion??saleSettings.version},input:{paymentMethod:input.paymentMethod,discountReason:p?.reason},time,requestId,snapshot:{...l.snapshot,orderId:id,orderItemId:l.id,role:actor.role,settingsVersion:p?.settingsVersion??saleSettings.version,reservedPriceKopecks:l.unitPriceKopecks,branchName:item.branch.name,employeeName:[actor.firstName,actor.lastName].filter(Boolean).join(' ')}}));if(outcome.status!==201)throw new Error('Grouped sale failed');}
 const updated=await update(tx,row,{status:'COMPLETED',completedAt:time,failedAttempts:0,blockedUntil:null});await audit(tx,updated,actor,'COMPLETED',requestId,{totalKopecks:total,paymentMethod:input.paymentMethod});return finish(good());
 });}
export async function recoverAdminOrderOperation(db,actor,id,operationId,security){const ids=await branchIds(db,actor);await loadAdminOrder(db,actor,id,ids);const op=await db.orderOperation.findUnique({where:{id:operationId}});if(!op||op.orderId!==id||op.ownerKey!==actorKey(security,actor)||!op.result)reject(404);return op.result;}
