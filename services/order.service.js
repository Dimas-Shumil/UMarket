import { randomUUID } from 'node:crypto';
import { equal } from '../config/auth.js';
import { reject, consentCode } from './auth.service.js';
import { buyerOwner, catalogLock, loadCheckout, orderConflict, quoteClaims } from './checkout.service.js';
import { GUEST_MS, MAX_PENDING, ownerKey, orderPurpose, readQuote, jsonSafe } from './order-policy.js';
import { guestDigest, guestSecret, checkOrderAccess } from './order-access.service.js';
import { lockItem, now, createLockedReservation, releaseLocked } from './reservation.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { openTransfer } from './transfer-policy.js';
import { lockedSession } from './shopping.service.js';
const transaction=(db,fn)=>db.$transaction(fn,{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000});
const include={items:{orderBy:{itemId:'asc'},include:{media:{include:{asset:true}}}},pickupBranch:{select:{name:true,address:true,publicSlug:true}}};
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const fingerprint=(security,action,input)=>security.digest('order-operation-v1',JSON.stringify([action,canonical({...input,...(input.lineIds&&{lineIds:[...input.lineIds].sort()})})]));
const lockOperation=(tx,id)=>tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${id},801))`;
const load=(tx,id)=>tx.order.findUnique({where:{id},include});
export function orderDto(row){return jsonSafe({id:row.id,number:row.number,status:row.status,fulfillmentMethod:row.fulfillmentMethod,paymentMethod:row.paymentMethod,pickupBranch:row.pickupBranch,itemsTotalKopecks:row.itemsTotalKopecks,deliveryKopecks:row.deliveryKopecks,totalKopecks:row.totalKopecks,currency:row.currency,confirmationDueAt:row.confirmationDueAt,createdAt:row.createdAt,cancelledAt:row.cancelledAt,cancelReason:row.cancelReason,version:row.version,items:row.items.map(l=>({id:l.id,priceKopecks:l.unitPriceKopecks,snapshot:l.snapshot,photos:l.media.map(m=>({url:`/api/orders/${row.id}/media/${m.assetId}/thumb.webp`,assetId:m.assetId})).filter(m=>m.url)}))});}
async function audit(tx,row,action,requestId){await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,action,requestId,changes:{status:row.status,version:row.version,reason:row.cancelReason??null}}});}
export async function createOrder(db,session,input,security,requestId){return transaction(db,async tx=>{
  await catalogLock(tx);const identity=await buyerOwner(tx,session),key=ownerKey(security,identity);
  const {operationId,...payload}=input, hash=fingerprint(security,'CREATE',payload);
  await lockOperation(tx,operationId);
  const prior=await tx.orderOperation.findUnique({where:{id:operationId}});
  if(prior){if(prior.ownerKey!==key||prior.action!=='CREATE'||!equal(prior.fingerprint,hash))orderConflict('Идентификатор операции уже использован.');return {row:await load(tx,prior.orderId),replay:true};}
  const time=await now(tx);
  if(await tx.order.count({where:{...identity,status:'PENDING_CONFIRMATION'}})>=MAX_PENDING)reject(429);
  if(await tx.orderOperation.count({where:{ownerKey:key,action:'CREATE',createdAt:{gt:new Date(+time-15*60_000)}}})>=5)reject(429);
  const claims=readQuote(security,input.quote,equal);
  if(!claims||claims.owner!==key||claims.expiresAt<=+time)orderConflict('Расчёт устарел.');
  const data=await loadCheckout(tx,identity,input,{lock:true});
  const {expiresAt,...old}=claims;
  if(expiresAt<=+data.time||JSON.stringify(old)!==JSON.stringify(quoteClaims(security,identity,input,data))||input.consentVersionId!==data.version.id)orderConflict('Цена, состав или условия изменились. Подтвердите новый расчёт.');
  const id=randomUUID(),guest=!!identity.guestSessionId;
  const consent=await tx.consentEvent.create({data:{...identity,versionId:data.version.id,purpose:consentCode,action:'ACCEPT'}});
  const order=await tx.order.create({data:{id,...identity,...(guest&&{guestAccessDigest:guestDigest(security,id,guestSecret(security,id)),guestAccessExpiresAt:new Date(+data.time+GUEST_MS)}),firstName:input.firstName,lastName:input.lastName||null,phone:input.phone,email:input.email,fulfillmentMethod:input.fulfillmentMethod,paymentMethod:input.paymentMethod,pickupBranchId:data.pickup?.id??null,...(input.deliveryAddress&&{deliveryAddress:input.deliveryAddress}),comment:input.comment||null,itemsTotalKopecks:data.total,deliveryKopecks:data.pickup?0n:null,totalKopecks:data.pickup?data.total:null,confirmationDueAt:data.due,createdAt:data.time,consentId:consent.id}});
  for(const r of data.rows){const item=r.item;
    const hold=await createLockedReservation(tx,{itemId:item.id,branchId:item.branchId,origin:'ORDER',phase:'PENDING_CONFIRMATION',purpose:orderPurpose(input.paymentMethod),createdAt:data.time,expiresAt:data.due,reservedPriceKopecks:item.priceKopecks,customerName:[input.firstName,input.lastName].filter(Boolean).join(' '),customerPhone:input.phone,policyVersion:data.settings.version},security,requestId);
    const line=await tx.orderItem.create({data:{orderId:id,itemId:item.id,productId:item.productId,reservationId:hold.id,sourceBranchId:item.branchId,unitPriceKopecks:item.priceKopecks,snapshot:r.snapshot}});
    if(r.assets.length)await tx.orderItemMedia.createMany({data:r.assets.map(asset=>({orderItemId:line.id,assetId:asset.id,checksum:asset.checksum}))});
  }
  await audit(tx,order,'ORDER_CREATED',requestId);
  await tx.orderOperation.create({data:{id:operationId,ownerKey:key,action:'CREATE',fingerprint:hash,resultCode:201,orderId:id}});
  const removed=await tx.cartLine.deleteMany({where:{id:{in:data.rows.map(r=>r.line.id)}}});if(removed.count!==data.rows.length)orderConflict('Корзина изменилась.');
  return {row:await load(tx,id),replay:false};
});}
export async function recoverOrder(db,session,operationId,security){return transaction(db,async tx=>{const identity=await buyerOwner(tx,session),key=ownerKey(security,identity);await lockOperation(tx,operationId);const op=await tx.orderOperation.findUnique({where:{id:operationId}});if(!op||op.ownerKey!==key||op.action!=='CREATE')reject(404);return load(tx,op.orderId);});}
export async function getOrder(db,id,session,secret,security){const row=await load(db,id);await checkOrderAccess(db,row,session,secret,security);return row;}
async function cancelLocked(tx,id,{session,secret,security,operationId,requestId,expiry=false}){
  // All Item locks before Order; references are immutable in 08.1.
  const ref=await tx.order.findUnique({where:{id},include:{items:{orderBy:{itemId:'asc'},select:{itemId:true,reservationId:true}}}});
  if(!ref){if(expiry)return null;reject(404);}
  let key, hash;
  if(!expiry){const fresh=await lockedSession(tx,session.id);await checkOrderAccess(tx,ref,fresh,secret,security);key=ownerKey(security,ref.customerId?{customerId:ref.customerId}:{guestSessionId:ref.guestSessionId});hash=fingerprint(security,'CANCEL',{id});await lockOperation(tx,operationId);const prior=await tx.orderOperation.findUnique({where:{id:operationId}});if(prior){if(prior.ownerKey!==key||prior.action!=='CANCEL'||prior.orderId!==id||!equal(prior.fingerprint,hash))orderConflict('Идентификатор операции уже использован.');return load(tx,id);}}
  for(const l of ref.items)await lockItem(tx,l.itemId);
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;
  const row=await tx.order.findUniqueOrThrow({where:{id}}),time=await now(tx);
  if(row.status==='PENDING_CONFIRMATION'){
    const holds=await tx.reservation.findMany({where:{id:{in:ref.items.map(l=>l.reservationId)}}});
    if(expiry&&row.confirmationDueAt>time)return null;
    if(holds.length!==ref.items.length||holds.some(h=>h.status!=='ACTIVE'||h.origin!=='ORDER'||!canReleaseReservation(h.paymentState))||await tx.transfer.findFirst({where:{itemId:{in:ref.items.map(l=>l.itemId)},...openTransfer},select:{id:true}})){
      if(expiry)return null;orderConflict('Отмена заблокирована: проверьте состояние оплаты и перемещения.');
    }
    for(const hold of holds){const outcome=await releaseLocked(tx,hold,expiry?'EXPIRED':'CANCELLED',null,requestId,true);if(outcome.status!==200||outcome.result.status==='ACTIVE')orderConflict('Резерв изменился.');}
    const updated=await tx.order.update({where:{id},data:{status:'CANCELLED',cancelledAt:time,cancelReason:expiry?'CONFIRMATION_TIMEOUT':'CUSTOMER_CANCELLED',version:{increment:1}}});await audit(tx,updated,'ORDER_CANCELLED',requestId);
  }
  if(!expiry)await tx.orderOperation.create({data:{id:operationId,ownerKey:key,action:'CANCEL',fingerprint:hash,resultCode:200,orderId:id}});
  return load(tx,id);
}
export const cancelOrder=(db,id,session,secret,operationId,security,requestId)=>{if(!session?.id)reject(401);return transaction(db,tx=>cancelLocked(tx,id,{session,secret,security,operationId,requestId}));};
export const expireOrder=(db,id)=>transaction(db,tx=>cancelLocked(tx,id,{expiry:true}));
export async function expireDueOrders(db,limit=100){const time=await now(db);const rows=await db.order.findMany({where:{status:'PENDING_CONFIRMATION',confirmationDueAt:{lte:time},items:{every:{reservation:{paymentState:{in:['NOT_STARTED','CONFIRMED_UNPAID']},item:{transfers:{none:openTransfer}}}}}},select:{id:true},orderBy:[{confirmationDueAt:'asc'},{id:'asc'}],take:limit});for(const {id} of rows)await expireOrder(db,id);}
