import {commercePolicy,isolatedPaymentTarget} from '../../config/commerce.js';

export const pickupActions=Object.freeze({
 CONFIRMED:'PICKUP_PROCESS',PROCESSING:'PICKUP_READY',READY_FOR_PICKUP:'PICKUP_HANDED_OVER'
});
export const shipmentActions=Object.freeze({
 PLANNED:'SHIPMENT_PREPARING',PREPARING:'SHIPMENT_READY',READY_TO_SHIP:'SHIPMENT_DISPATCHED',SHIPPED:'SHIPMENT_DELIVERED'
});
const shipmentStatus={
 SHIPMENT_PREPARING:'PREPARING',SHIPMENT_READY:'READY_TO_SHIP',
 SHIPMENT_DISPATCHED:'SHIPPED',SHIPMENT_DELIVERED:'DELIVERED'
};
export const isTestPayment=p=>p?.provider==='FAKE'||(p?.provider==='YOOKASSA'&&p.providerTest===true);
export const successfulPayment=row=>row.payments?.find(p=>p.status==='SUCCEEDED')??null;
export function fulfillmentEnabled(env=process.env){
 try {
  const cfg=commercePolicy(env);
  return env.PAID_FULFILLMENT_ENABLED==='1'&&process.env.NODE_ENV==='test'&&process.env.JM_TEST_DB==='1'&&env.NODE_ENV==='test'&&cfg.COMMERCE_MODE==='qa'&&cfg.ORDERS_ENABLED&&isolatedPaymentTarget(env)==='jewelry_market_test';
 } catch {return false;}
}
export async function assertFulfillmentQa(tx,env){
 const unavailable=()=>Object.assign(new Error('Исполнение предоплаты отключено вне изолированного тестового контура.'),{status:503});
 if(!fulfillmentEnabled(env))throw unavailable();
 const [target]=await tx.$queryRaw`SELECT current_database() AS name, host(inet_server_addr()) AS address`;
 if(target?.name!=='jewelry_market_test'||!['127.0.0.1','::1'].includes(target.address))throw unavailable();
}
export function shipmentView(shipment,events=[]){
 const history=events.filter(e=>e.shipmentId===shipment.id).sort((a,b)=>a.orderVersion-b.orderVersion);
 const latest=history.at(-1),dispatch=history.find(e=>e.action==='SHIPMENT_DISPATCHED');
 return {...shipment,status:shipmentStatus[latest?.action]??shipment.status,trackingNumber:dispatch?.trackingNumber??shipment.trackingNumber};
}
export function paidShipments(row,payment=successfulPayment(row)){
 if(!payment)return [];
 const quote=row.logistics?.quotes?.find(q=>q.id===payment?.deliveryQuoteId);
 return (quote?.shipments??[]).map(s=>shipmentView(s,row.fulfillmentEvents));
}
export const paymentReadSelect={where:{status:'SUCCEEDED'},select:{id:true,status:true,provider:true,providerTest:true,deliveryQuoteId:true,amountKopecks:true,itemsKopecks:true,deliveryKopecks:true,updatedAt:true}};
export const fulfillmentReadSelect={orderBy:{orderVersion:'asc'},select:{shipmentId:true,orderVersion:true,action:true,trackingNumber:true}};

// This is an informational storage policy, not the immutable original payment/hold deadline.
export const paidStorageUntil=(payment,days=14)=>payment?new Date(+new Date(payment.updatedAt)+days*86400000):null;
export async function paidPickupDays(db){return (await db.reservationSettings.findUniqueOrThrow({where:{id:1},select:{paidPickupDays:true}})).paidPickupDays;}
