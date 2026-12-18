import {randomUUID} from 'node:crypto';
import {equal} from '../../config/auth.js';
import {inventoryTransaction} from '../admin-staff.service.js';
import {branchIds,loadAdminOrder} from '../order-read.service.js';
import {lockLogisticsOrder} from '../order-logistics.service.js';
import {reject} from '../auth.service.js';
import {now,operation,denied} from '../reservation.service.js';
import {pickupCode} from '../order-access.service.js';
import {commitLockedSale} from '../offline-sale.service.js';
import {jsonSafe} from '../order-policy.js';
import {assertFulfillmentQa,isTestPayment,pickupActions,shipmentActions,shipmentView} from './fulfillment-policy.js';

const good=()=>({status:200,result:{ok:true}});
const canAct=(actor,ids,bid)=>actor.role==='OWNER'||(actor.role==='MANAGER'&&ids.has(bid));
const resultOf=e=>e.action==='PICKUP_CODE_REJECTED'?denied('Код не подтверждён.'):good();
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const validText=(s,max)=>typeof s==='string'&&s===s.trim()&&s.length>0&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s);
export function validateFulfillmentInput(input){
 const action=input?.action;
 if(!input||typeof input.operationId!=='string'||!uuid.test(input.operationId)||!Number.isSafeInteger(input.version)||input.version<1||![...Object.values(pickupActions),...Object.values(shipmentActions)].includes(action))reject(400);
 const required=action.startsWith('SHIPMENT_')?['shipmentId']:action==='PICKUP_HANDED_OVER'?['confirmationCode']:[];
 if(action==='SHIPMENT_DISPATCHED')required.push('trackingNumber');
 if(action==='SHIPMENT_DELIVERED')required.push('evidence');
 if(Object.keys(input).some(k=>!['action','operationId','version',...required].includes(k))||required.some(k=>!input[k]))reject(400);
 if(input.shipmentId&&(typeof input.shipmentId!=='string'||!uuid.test(input.shipmentId))||input.confirmationCode&&(typeof input.confirmationCode!=='string'||!/^[A-F0-9]{16}$/.test(input.confirmationCode))||input.trackingNumber&&!validText(input.trackingNumber,120)||input.evidence&&!validText(input.evidence,300))reject(400);
 return input;
}
const fingerprint=(security,id,input)=>security.digest('paid-fulfillment-v1',JSON.stringify([id,input.action,input.version,input.shipmentId??null,input.trackingNumber??null,input.evidence??null,input.confirmationCode??null]));
export async function recoverFulfillment(db,actor,id,opId){
 const ids=await branchIds(db,actor);await loadAdminOrder(db,actor,id,ids);
 const e=await db.fulfillmentEvent.findUnique({where:{id:opId}});
 if(!e||e.orderId!==id||e.employeeId!==actor.id||!canAct(actor,ids,e.branchId))reject(404);
 return resultOf(e);
}
export async function paidOrderOperation(db,session,id,input,requestId,security,env=process.env){
 validateFulfillmentInput(input);
 return inventoryTransaction(db,session,async(tx,actor)=>{
  await assertFulfillmentQa(tx,env);
  const ids=await branchIds(tx,actor);
  await loadAdminOrder(tx,actor,id,ids);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.operationId},905))`;
  await lockLogisticsOrder(tx,id);
  const row=await loadAdminOrder(tx,actor,id,ids),hash=fingerprint(security,id,input);
  const prior=await tx.fulfillmentEvent.findUnique({where:{id:input.operationId}});
  if(prior){
   if(prior.orderId!==id||prior.employeeId!==actor.id||!canAct(actor,ids,prior.branchId)||!equal(prior.fingerprint,hash))return denied('Идентификатор операции уже использован.');
   return resultOf(prior);
  }
  if(row.version!==input.version||['CANCELLED','COMPLETED'].includes(row.status)||row.issues.some(i=>!i.resolvedAt)||row.logistics?.cancellationRequestedAt)return denied('Заказ изменился или требует проверки.');
  const payment=await tx.payment.findFirst({where:{orderId:id,status:'SUCCEEDED'},include:{items:true,events:{where:{status:'SUCCEEDED'},take:1},deliveryQuote:{include:{shipments:{include:{items:true}}}}}});
  if(!payment||!isTestPayment(payment)||payment.events[0]?.version!==payment.version||payment.events[0]?.source!=='PROVIDER'||payment.events[0]?.reason!=='PROVIDER_RESULT')return denied('Нет подтверждённой тестовой оплаты.');
  const shipment=input.shipmentId?payment.deliveryQuote?.shipments.find(s=>s.id===input.shipmentId):null;
  const branchId=input.shipmentId?shipment?.sourceBranchId:row.pickupBranchId;
  if(!branchId||!canAct(actor,ids,branchId))reject(403);
  const time=await now(tx);
  let action=input.action,lines=row.items;
  if(input.shipmentId){
   if(row.fulfillmentMethod!=='SHIPPING'||!shipment||shipmentActions[shipmentView(shipment,row.fulfillmentEvents).status]!==action)return denied('Недопустимый переход отправления.');
   lines=lines.filter(l=>shipment.items.some(s=>s.orderItemId===l.id));
  }else{
   if(row.fulfillmentMethod!=='PICKUP'||pickupActions[row.status]!==action)return denied('Недопустимый переход самовывоза.');
   if(action==='PICKUP_HANDED_OVER'){
    if(row.blockedUntil&&row.blockedUntil>time)return denied('Код временно заблокирован.');
    if(!equal(input.confirmationCode,pickupCode(security,id)))action='PICKUP_CODE_REJECTED';
   }
  }
  const prepared=[];
  for(const l of lines){
   const pi=payment.items.find(x=>x.orderItemId===l.id),i=l.item,r=l.reservation;
   if(!pi||pi.itemId!==i.id||pi.reservationId!==r.id||pi.branchId!==branchId||i.branchId!==branchId||r.branchId!==branchId||r.status!=='ACTIVE'||r.paymentState!=='SUCCEEDED'||i.status!=='AT_BRANCH'||!i.branch.active||i.isDemo||i.product.isDemo||i.product.status==='ARCHIVED'||i.transfers.length||pi.catalogKopecks!==i.priceKopecks)return denied('Оплаченный экземпляр недоступен.');
   const base=pi.catalogKopecks<r.reservedPriceKopecks?pi.catalogKopecks:r.reservedPriceKopecks;
   if(pi.amountKopecks<=0n||pi.amountKopecks>base)return denied('Несогласованный финансовый снимок.');
   prepared.push({l,pi,base});
  }
  if(!prepared.length)return denied('Пустое исполнение.');
  const [refund]=await tx.$queryRaw`SELECT refund_fulfillment_block(${payment.id}::uuid,${shipment?.id??null}::uuid) AS blocked`;
  if(refund?.blocked)return denied('Исполнение заблокировано финансовым возвратом.');
  const event=await tx.fulfillmentEvent.create({data:{id:input.operationId,orderId:id,paymentId:payment.id,paymentEventId:payment.events[0].id,shipmentId:shipment?.id??null,branchId,employeeId:actor.id,orderVersion:row.version+1,action,fingerprint:hash,trackingNumber:input.trackingNumber??null,evidence:input.evidence??null,createdAt:time}});
  const handedOver=['PICKUP_HANDED_OVER','SHIPMENT_DELIVERED'].includes(action);
  if(handedOver){
   for(const {l,pi,base} of prepared){
    const opId=randomUUID(),discount=base-pi.amountKopecks;
    // The order already owns the immutable photo/document manifest, so the existing collection fallback is sufficient.
    const historySnapshot={salePhotoRefs:[],saleDocumentRefs:[],categorySlug:pi.snapshot.categorySlug??null,category:pi.snapshot.category??null};
    const outcome=await operation(tx,actor,opId,{action:'SALE',orderId:id,itemId:l.itemId,fulfillmentEventId:event.id},()=>commitLockedSale(tx,actor,{
     item:l.item,reservation:l.reservation,operationId:opId,base,calculated:{total:pi.amountKopecks,discount},limit:null,settings:{version:l.reservation.policyVersion},
     input:{paymentMethod:'PREPAID',discountReason:discount>0n?'Согласованная стоимость оплаченного заказа':null},time,requestId,historySnapshot,
     snapshot:{...pi.snapshot,orderId:id,orderItemId:l.id,paymentId:payment.id,paymentItemId:pi.id,fulfillmentEventId:event.id,fulfillmentBranchName:l.item.branch.name}
    }));
    if(outcome.status!==201)throw new Error('Paid sale failed');
    await tx.fulfillmentItem.create({data:{paymentItemId:pi.id,orderItemId:l.id,saleId:outcome.result.id,eventId:event.id}});
   }
  }
  const remaining=await tx.paymentItem.count({where:{paymentId:payment.id,fulfillmentItem:null}});
  const status=remaining===0?'COMPLETED':['PICKUP_READY','PICKUP_CODE_REJECTED'].includes(action)?'READY_FOR_PICKUP':'PROCESSING';
  const attempts=row.blockedUntil?1:Math.min(5,row.failedAttempts+1);
  await tx.order.update({where:{id},data:{status,version:{increment:1},...(status==='COMPLETED'&&{completedAt:time}),...(action==='PICKUP_HANDED_OVER'&&{failedAttempts:0,blockedUntil:null}),...(action==='PICKUP_CODE_REJECTED'&&{failedAttempts:attempts,blockedUntil:attempts===5?new Date(+time+15*60000):null})}});
  await tx.auditEvent.create({data:{objectType:'Order',objectId:id,actorId:actor.id,branchId,requestId,action:'ORDER_'+action,changes:jsonSafe({status,version:row.version+1,fulfillmentEventId:event.id,paymentId:payment.id,shipmentId:shipment?.id??null,fulfilledItems:handedOver?prepared.map(x=>x.pi.id):[],amountKopecks:handedOver?prepared.reduce((n,x)=>n+x.pi.amountKopecks,0n):0n})}});
  if(status==='COMPLETED')await tx.auditEvent.create({data:{objectType:'Order',objectId:id,actorId:actor.id,branchId,requestId,action:'ORDER_FULFILLED',changes:jsonSafe({status,paymentId:payment.id,fulfillmentEventId:event.id,amountKopecks:payment.amountKopecks})}});
  return resultOf(event);
 });
}
