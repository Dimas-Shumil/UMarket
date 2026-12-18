import {paymentReadSelect,fulfillmentReadSelect,successfulPayment,paidShipments,isTestPayment,paidStorageUntil,paidPickupDays} from './fulfillment/fulfillment-policy.js';
import { requireCommerce } from './commerce.service.js';
import { orderOwnerWhere } from './account-policy.js';
import { freezeDocuments,documentRefs,consumerSnapshot } from './account-history.service.js';
import { randomUUID } from 'node:crypto';
import { equal } from '../config/auth.js';
import { reject, consentCode } from './auth.service.js';
import { buyerOwner, catalogLock, loadCheckout, orderConflict, quoteClaims } from './checkout.service.js';
import { GUEST_MS, MAX_PENDING, ownerKey, orderPurpose, readQuote, jsonSafe } from './order-policy.js';
import { guestDigest, guestSecret, checkOrderAccess, pickupCode } from './order-access.service.js';
import { lockItem, now, createLockedReservation, releaseLocked } from './reservation.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { openTransfer } from './transfer-policy.js';
import { queueOrderMail,queueLogisticsMail } from './order-notification.service.js';
import { logisticsInclude,requestLogisticsCancellation,loadLogisticsOrder,bumpLogisticsOrder } from './order-logistics.service.js';
import { logisticsView,quoteIsCurrent } from './order-logistics-policy.js';
import { lockedSession } from './shopping.service.js';
const transaction=(db,fn)=>db.$transaction(fn,{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000});
const buyerOrderBaseInclude={payments:paymentReadSelect,accountLink:true,addressRevisions:{orderBy:{version:'desc'},take:1},logistics:{include:logisticsInclude},issues:true,items:{orderBy:{itemId:'asc'},include:{item:{select:{branchId:true,status:true}},media:{include:{asset:true}},reservation:true,adjustments:{orderBy:{orderVersion:'desc'},take:1}}},pickupBranch:{select:{name:true,address:true,publicSlug:true}}};
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const fingerprint=(security,action,input)=>security.digest('order-operation-v1',JSON.stringify([action,canonical({...input,...(input.lineIds&&{lineIds:[...input.lineIds].sort()})})]));
const lockOperation=(tx,id)=>tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${id},801))`;
export const buyerOrderInclude={...buyerOrderBaseInclude,fulfillmentEvents:fulfillmentReadSelect};
export async function load(tx,id){const row=await tx.order.findUnique({where:{id},include:buyerOrderBaseInclude});if(row?.payments?.length){if(row.status!=='CONFIRMED')row.fulfillmentEvents=await tx.fulfillmentEvent.findMany({where:{orderId:id},...fulfillmentReadSelect});if(row.fulfillmentMethod==='PICKUP')row.paidPickupDays=await paidPickupDays(tx);}return row;}
export function orderDto(row,security,storageDays=row.paidPickupDays??14){const paid=successfulPayment(row);return jsonSafe({logistics:logisticsView(row),claimableGuest:!!row.guestSessionId&&!row.accountLink,testPayment:isTestPayment(paid),paidStorageUntil:paid&&row.fulfillmentMethod==='PICKUP'?paidStorageUntil(paid,storageDays):null,paymentState:paid?'PAID_ONLINE':row.status==='COMPLETED'&&['CASH','CARD_PICKUP'].includes(row.paymentMethod)?'PAID_ON_PICKUP':row.status==='CANCELLED'?'CANCELLED':'NOT_CONFIRMED',transfers:(row.logistics?.transfers??[]).map(t=>({id:t.id,status:t.status,expectedArrivalAt:t.expectedArrivalAt})),shipments:(paid?paidShipments(row,paid):(row.logistics?.quotes?.[0]?.shipments??[]).filter(s=>quoteIsCurrent(row,row.logistics.quotes[0],new Date())||['SHIPPED','DELIVERED'].includes(s.status))).map(s=>({id:s.id,status:s.status,trackingNumber:s.trackingNumber,carrierName:s.carrierName,shippingMethod:s.shippingMethod,expectedDeliveryFrom:s.expectedDeliveryFrom,expectedDeliveryTo:s.expectedDeliveryTo,items:s.items.map(i=>i.orderItemId)})),id:row.id,number:row.number,status:row.status,fulfillmentMethod:row.fulfillmentMethod,requestedDeliveryMode:row.requestedDeliveryMode,deliveryAddress:row.addressRevisions?.[0]?.address??row.deliveryAddress,paymentMethod:row.paymentMethod,pickupBranch:row.pickupBranch,itemsTotalKopecks:row.agreedItemsKopecks??row.itemsTotalKopecks,originalItemsKopecks:row.itemsTotalKopecks,reserveUntil:row.reserveUntil,canCancel:!row.logistics?.cancellationRequestedAt&&!['CANCELLED','COMPLETED'].includes(row.status)&&row.items.every(l=>canReleaseReservation(l.reservation?.paymentState)),pickupCode:security&&row.status==='READY_FOR_PICKUP'?pickupCode(security,row.id):undefined,deliveryKopecks:paid?.deliveryKopecks??row.deliveryKopecks,totalKopecks:paid?paid.amountKopecks:row.fulfillmentMethod==='PICKUP'?(row.agreedItemsKopecks??row.totalKopecks):row.totalKopecks,currency:row.currency,confirmationDueAt:row.confirmationDueAt,createdAt:row.createdAt,cancelledAt:row.cancelledAt,cancelReason:row.cancelReason,version:row.version,items:row.items.map(l=>({id:l.id,priceKopecks:l.adjustments?.[0]?.newPriceKopecks??l.unitPriceKopecks,snapshot:consumerSnapshot(l.snapshot),photos:l.media.map(m=>({url:`/api/orders/${row.id}/media/${m.assetId}/thumb.webp`,assetId:m.assetId})).filter(m=>m.url)}))});}
async function audit(tx,row,action,requestId){await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,action,requestId,changes:{status:row.status,version:row.version,reason:row.cancelReason??null}}});}
export async function createOrder(db,session,input,security,requestId,env=process.env){return transaction(db,async tx=>{
  await catalogLock(tx);const identity=await buyerOwner(tx,session),key=ownerKey(security,identity);
  const {operationId,...payload}=input, hash=fingerprint(security,'CREATE',payload);
  await lockOperation(tx,operationId);
  const prior=await tx.orderOperation.findUnique({where:{id:operationId}});
  if(prior){if(prior.ownerKey!==key||prior.action!=='CREATE'||!equal(prior.fingerprint,hash))orderConflict('Идентификатор операции уже использован.');const row=await load(tx,prior.orderId);await checkOrderAccess(tx,row,session,null,security);return {row,replay:true};}
  requireCommerce('orders',env);
  const time=await now(tx);
  if(await tx.order.count({where:{...(identity.customerId?orderOwnerWhere(identity.customerId):identity),status:{notIn:['CANCELLED','COMPLETED']}}})>=MAX_PENDING)reject(429);
  if(await tx.orderOperation.count({where:{ownerKey:key,action:'CREATE',createdAt:{gt:new Date(+time-15*60_000)}}})>=5)reject(429);
  const claims=readQuote(security,input.quote,equal);
  if(!claims||claims.owner!==key||claims.expiresAt<=+time)orderConflict('Расчёт устарел.');
  const data=await loadCheckout(tx,identity,input,{lock:true});
  const {expiresAt,...old}=claims;
  if(expiresAt<=+data.time||JSON.stringify(old)!==JSON.stringify(quoteClaims(security,identity,input,data))||input.consentVersionId!==data.version.id)orderConflict('Цена, состав или условия изменились. Подтвердите новый расчёт.');
  const id=randomUUID(),guest=!!identity.guestSessionId;
  const consent=await tx.consentEvent.create({data:{...identity,versionId:data.version.id,purpose:consentCode,action:'ACCEPT'}});
  const order=await tx.order.create({data:{id,...identity,...(guest&&{guestAccessDigest:guestDigest(security,id,guestSecret(security,id)),guestAccessExpiresAt:new Date(+data.time+GUEST_MS)}),firstName:input.firstName,lastName:input.lastName||null,phone:input.phone,email:input.email,fulfillmentMethod:input.fulfillmentMethod,paymentMethod:input.paymentMethod,requestedDeliveryMode:input.deliveryMode??null,pickupBranchId:data.pickup?.id??null,...(input.deliveryAddress&&{deliveryAddress:input.deliveryAddress}),comment:input.comment||null,itemsTotalKopecks:data.total,deliveryKopecks:data.pickup?0n:null,totalKopecks:data.pickup?data.total:null,confirmationDueAt:data.due,createdAt:data.time,consentId:consent.id}});
  for(const r of data.rows){const item=r.item;
    const hold=await createLockedReservation(tx,{itemId:item.id,branchId:item.branchId,origin:'ORDER',phase:'PENDING_CONFIRMATION',purpose:orderPurpose(input.paymentMethod),createdAt:data.time,expiresAt:data.due,reservedPriceKopecks:item.priceKopecks,customerName:[input.firstName,input.lastName].filter(Boolean).join(' '),customerPhone:input.phone,policyVersion:data.settings.version},security,requestId);
    const refs=documentRefs(await tx.itemDocument.findMany({where:{itemId:item.id},include:{asset:true},orderBy:[{position:'asc'},{id:'asc'}]}));
    const line=await tx.orderItem.create({data:{orderId:id,itemId:item.id,productId:item.productId,reservationId:hold.id,sourceBranchId:item.branchId,unitPriceKopecks:item.priceKopecks,snapshot:{...r.snapshot,documentRefs:refs}}});
    await freezeDocuments(tx,'orderItemDocument','orderItemId',line.id,refs);
    if(r.assets.length)await tx.orderItemMedia.createMany({data:r.assets.map(asset=>({orderItemId:line.id,assetId:asset.id,checksum:asset.checksum}))});
  }
  await audit(tx,order,'ORDER_CREATED',requestId);
  await queueOrderMail(tx,order,'ORDER_CREATED',security);
  await tx.orderOperation.create({data:{id:operationId,ownerKey:key,action:'CREATE',fingerprint:hash,resultCode:201,orderId:id}});
  const removed=await tx.cartLine.deleteMany({where:{id:{in:data.rows.map(r=>r.line.id)}}});if(removed.count!==data.rows.length)orderConflict('Корзина изменилась.');
  return {row:await load(tx,id),replay:false};
});}
export async function recoverOrder(db,session,operationId,security){return transaction(db,async tx=>{const identity=await buyerOwner(tx,session),key=ownerKey(security,identity);await lockOperation(tx,operationId);const op=await tx.orderOperation.findUnique({where:{id:operationId}});if(!op||op.ownerKey!==key||op.action!=='CREATE')reject(404);await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${op.orderId}::uuid FOR SHARE`;const row=await load(tx,op.orderId);await checkOrderAccess(tx,row,session,null,security);return row;});}
export async function getOrder(db,id,session,secret,security){return transaction(db,async tx=>{await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR SHARE`;const row=await load(tx,id);await checkOrderAccess(tx,row,session,secret,security);return row;});}
async function cancelLocked(tx,id,{session,secret,security,operationId,requestId,expiry=false}){
  // All Item locks before Order; references are immutable in 08.1.
  const ref=await tx.order.findUnique({where:{id},include:{items:{orderBy:{itemId:'asc'},select:{itemId:true,reservationId:true}}}});
  if(!ref){if(expiry)return null;reject(404);}
  let key, hash;
  if(!expiry){const fresh=await lockedSession(tx,session.id);await checkOrderAccess(tx,ref,fresh,secret,security);key=ownerKey(security,ref.customerId?{customerId:ref.customerId}:{guestSessionId:ref.guestSessionId});hash=fingerprint(security,'CANCEL',{id});await lockOperation(tx,operationId);const prior=await tx.orderOperation.findUnique({where:{id:operationId}});if(prior){if(prior.ownerKey!==key||prior.action!=='CANCEL'||prior.orderId!==id||!equal(prior.fingerprint,hash))orderConflict('Идентификатор операции уже использован.');await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR SHARE`;await checkOrderAccess(tx,ref,fresh,secret,security);return load(tx,id);}}
  for(const l of ref.items)await lockItem(tx,l.itemId);
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;
  const row=await tx.order.findUniqueOrThrow({where:{id}}),time=await now(tx);
  if(!expiry)await checkOrderAccess(tx,row,session,secret,security);
  if(row.status==='COMPLETED'){if(expiry)return null;orderConflict('Заказ уже завершён.');}
  if(row.status!=='CANCELLED'){
    if(await tx.payment.findFirst({where:{orderId:id,status:'SUCCEEDED'},select:{id:true}}))return expiry?null:{blocked:true};
    const holds=await tx.reservation.findMany({where:{id:{in:ref.items.map(l=>l.reservationId)}}});
    if(expiry&&(row.reserveUntil??row.confirmationDueAt)>time)return null;
    const linkedOpen=await tx.transfer.count({where:{orderItem:{orderId:id},...openTransfer}});
    if(linkedOpen&&expiry){await recordOrderIssue(tx,id,'RELEASE_BLOCKED','Срок удержания истёк при открытом перемещении. Резерв сохранён.');await queueLogisticsMail(tx,row,'ORDER_LOGISTICS_ISSUE',`overdue:${+row.reserveUntil}`,security);return null;}
    if(linkedOpen&&!expiry&&await requestLogisticsCancellation(tx,row,null,'CUSTOMER_CANCELLED',requestId)){await queueLogisticsMail(tx,row,'ORDER_CANCELLATION_REQUESTED',row.id,security);await tx.orderOperation.create({data:{id:operationId,ownerKey:key,action:'CANCEL',fingerprint:hash,resultCode:200,orderId:id}});return load(tx,id);}
    if(holds.length!==ref.items.length||holds.some(h=>h.status!=='ACTIVE'||h.origin!=='ORDER'||!canReleaseReservation(h.paymentState))||await tx.transfer.findFirst({where:{itemId:{in:ref.items.map(l=>l.itemId)},...openTransfer},select:{id:true}})){
      await recordOrderIssue(tx,id,'RELEASE_BLOCKED','Небезопасное состояние резервов или оплаты.');return expiry?null:{blocked:true};
    }
    const plan=await tx.orderLogistics.findUnique({where:{orderId:id}});
    await releaseOrderGroup(tx,row,holds,{time,expiry:expiry&&!plan?.cancellationRequestedAt,reason:plan?.cancellationReason??(expiry?(row.confirmedAt?'RESERVATION_EXPIRED':'CONFIRMATION_TIMEOUT'):'CUSTOMER_CANCELLED'),requestId});
    if(security)await queueOrderMail(tx,await tx.order.findUniqueOrThrow({where:{id}}),'ORDER_CANCELLED',security);
  }
  if(!expiry)await tx.orderOperation.create({data:{id:operationId,ownerKey:key,action:'CANCEL',fingerprint:hash,resultCode:200,orderId:id}});
  return load(tx,id);
}
export async function cancelOrder(db,id,session,secret,operationId,security,requestId){if(!session?.id)reject(401);const result=await transaction(db,tx=>cancelLocked(tx,id,{session,secret,security,operationId,requestId}));if(result?.blocked)orderConflict('Отмена заблокирована: проверьте состояние оплаты и перемещения.');return result;}
export const expireOrder=(db,id,security)=>transaction(db,tx=>cancelLocked(tx,id,{expiry:true,security}));
export async function expireDueOrders(db,limit=100,security){
  const time=await now(db),where={payments:{none:{status:'SUCCEEDED'}},status:{in:['PENDING_CONFIRMATION','CONFIRMED','PROCESSING','READY_FOR_PICKUP']},OR:[{reserveUntil:null,confirmationDueAt:{lte:time}},{reserveUntil:{lte:time}}]};
  // Unsafe orders are recorded separately; do not starve releasable orders.
  const safe={items:{every:{reservation:{paymentState:{in:['NOT_STARTED','CONFIRMED_UNPAID']}},item:{transfers:{none:openTransfer}}}}};
  const rows=await db.order.findMany({where:{AND:[where,safe]},select:{id:true},orderBy:[{confirmationDueAt:'asc'},{id:'asc'}],take:limit});for(const {id} of rows)await expireOrder(db,id,security);
  const blocked=await db.order.findMany({where:{AND:[where,{NOT:safe}],issues:{none:{code:'RELEASE_BLOCKED',resolvedAt:null}}},select:{id:true},take:limit});for(const {id} of blocked)await expireOrder(db,id,security);
}
export async function recordOrderIssue(tx,id,code,reason,employeeId=null){if(!await tx.orderIssue.findFirst({where:{orderId:id,code,resolvedAt:null}}))await tx.orderIssue.create({data:{orderId:id,code,reason,employeeId}});}
// All Item locks and Order lock are held by caller; no partial release.
export async function releaseOrderGroup(tx,row,holds,{time,expiry=false,reason,requestId,actorId=null,quarantineItemId=null}){
  if(!holds.length||holds.some(h=>h.status!=='ACTIVE'||h.origin!=='ORDER'||!canReleaseReservation(h.paymentState)))orderConflict('Отмена заблокирована.');
  for(const hold of holds){const outcome=await releaseLocked(tx,hold,expiry?'EXPIRED':'CANCELLED',actorId,requestId,true);if(outcome.status!==200||outcome.result.status==='ACTIVE')orderConflict('Резерв изменился.');}
  const issues=await tx.orderIssue.findMany({where:{orderId:row.id,code:{startsWith:'ITEM_'},resolvedAt:null}});
  const rejected=await tx.orderItem.findMany({where:{orderId:row.id,verification:{is:{available:false}}},select:{itemId:true}});
  const quarantine=new Set([quarantineItemId,...issues.map(i=>i.code.slice(5)),...rejected.map(l=>l.itemId)].filter(Boolean));
  for(const itemId of quarantine){const hold=holds.find(h=>h.itemId===itemId);if(!hold)continue;await tx.item.update({where:{id:itemId},data:{status:'INSPECTION',version:{increment:1}}});await tx.auditEvent.create({data:{objectType:'Item',objectId:itemId,branchId:hold.branchId,actorId,requestId,action:'ORDER_ITEM_QUARANTINED',changes:{orderId:row.id,status:'INSPECTION'}}});}
  const updated=await tx.order.update({where:{id:row.id},data:{status:'CANCELLED',cancelledAt:time,cancelReason:reason,version:{increment:1}}});
  await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,action:'ORDER_CANCELLED',actorId,requestId,changes:{status:updated.status,version:updated.version,reason,quarantineItemIds:[...quarantine]}}});return updated;
}

export async function decideDelivery(db,id,session,secret,input,security,requestId){
 if(!session?.id)reject(401);
 return transaction(db,async tx=>{
  const fresh=await lockedSession(tx,session.id),ref=await tx.order.findUnique({where:{id},include:{items:{orderBy:{itemId:'asc'},select:{itemId:true}}}});
  await checkOrderAccess(tx,ref,fresh,secret,security);
  const key=ownerKey(security,ref.customerId?{customerId:ref.customerId}:{guestSessionId:ref.guestSessionId}),hash=fingerprint(security,'DELIVERY_DECISION',{id,quoteId:input.quoteId,accepted:input.accepted});
  await lockOperation(tx,input.operationId);
  const prior=await tx.orderOperation.findUnique({where:{id:input.operationId}});
  if(prior){if(prior.ownerKey!==key||prior.action!=='DELIVERY_DECISION'||prior.orderId!==id||!equal(prior.fingerprint,hash))orderConflict('Идентификатор операции уже использован.');await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR SHARE`;await checkOrderAccess(tx,ref,fresh,secret,security);return load(tx,id);}
  for(const l of ref.items)await lockItem(tx,l.itemId);
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;
  await checkOrderAccess(tx,ref,fresh,secret,security);
  const row=await loadLogisticsOrder(tx,id),quote=row.logistics?.quotes[0],time=await now(tx);
  if(!quote||quote.id!==input.quoteId||!quoteIsCurrent(row,quote,time)||quote.consent||row.reserveUntil<=time||row.issues.some(i=>!i.resolvedAt)||row.items.some(l=>l.reservation.status!=='ACTIVE'||!canReleaseReservation(l.reservation.paymentState)))orderConflict('Условия устарели. Обновите заказ.');
  await tx.deliveryConsent.create({data:{quoteId:quote.id,accepted:input.accepted,createdAt:time}});
  await bumpLogisticsOrder(tx,row,null,requestId,input.accepted?'DELIVERY_ACCEPTED':'DELIVERY_REJECTED',{quoteId:quote.id});
  await queueLogisticsMail(tx,row,'ORDER_DELIVERY_DECIDED',quote.id,security,{quoteId:quote.id});
  await tx.orderOperation.create({data:{id:input.operationId,orderId:id,ownerKey:key,action:'DELIVERY_DECISION',fingerprint:hash,resultCode:200,result:{status:200,result:{quoteId:quote.id,accepted:input.accepted}}}});
  return load(tx,id);
 });
}

export async function changeOrderDeliveryAddress(db,id,session,secret,input,security,requestId){
 if(!session?.id)reject(401);
 return transaction(db,async tx=>{
  const fresh=await lockedSession(tx,session.id),ref=await tx.order.findUnique({where:{id},include:{items:{orderBy:{itemId:'asc'},select:{itemId:true}}}});
  await checkOrderAccess(tx,ref,fresh,secret,security);
  const key=ownerKey(security,ref.customerId?{customerId:ref.customerId}:{guestSessionId:ref.guestSessionId}),hash=fingerprint(security,'DELIVERY_ADDRESS',{id,version:input.version,address:input.address});
  await lockOperation(tx,input.operationId);
  const prior=await tx.orderOperation.findUnique({where:{id:input.operationId}});
  if(prior){if(prior.ownerKey!==key||prior.action!=='DELIVERY_ADDRESS'||prior.orderId!==id||!equal(prior.fingerprint,hash))orderConflict('Идентификатор операции уже использован.');await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR SHARE`;await checkOrderAccess(tx,ref,fresh,secret,security);return load(tx,id);}
  for(const l of ref.items)await lockItem(tx,l.itemId);
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;
  await checkOrderAccess(tx,ref,fresh,secret,security);
  const row=await loadLogisticsOrder(tx,id),time=await now(tx);
  if(row.version!==input.version||row.fulfillmentMethod!=='SHIPPING'||!['PENDING_CONFIRMATION','CONFIRMED'].includes(row.status)||row.logistics?.cancellationRequestedAt||(row.reserveUntil??row.confirmationDueAt)<=time||row.items.some(l=>l.reservation.status!=='ACTIVE'||!canReleaseReservation(l.reservation.paymentState)))orderConflict('Изменение адреса недоступно.');
  const revision=await tx.orderAddressRevision.create({data:{orderId:id,version:(row.addressRevisions[0]?.version??0)+1,address:input.address,createdAt:time}});
  await bumpLogisticsOrder(tx,row,null,requestId,'DELIVERY_ADDRESS_CHANGED',{addressRevisionId:revision.id});
  await tx.orderOperation.create({data:{id:input.operationId,orderId:id,ownerKey:key,action:'DELIVERY_ADDRESS',fingerprint:hash,resultCode:200,result:{status:200,result:{addressRevisionId:revision.id}}}});
  return load(tx,id);
 });
}
