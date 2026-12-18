export const MAX_KOPECKS=9223372036854775807n;
export const openStatuses=['REQUESTED','READY','IN_TRANSIT','RETURNING'];
export const isOpen=t=>openStatuses.includes(t.status);
export const isTransit=t=>['IN_TRANSIT','RETURNING'].includes(t.status);
export function destinationFor(row,mode,branchId){
 if(row.fulfillmentMethod==='PICKUP')return mode==='PICKUP'&&branchId===row.pickupBranchId?branchId:null;
 return mode==='CONSOLIDATED_SHIPPING'?branchId:null;
}
export function shipmentGroups(row,plan){
 const groups=new Map();
 for(const line of row.items){const id=plan.consolidationBranchId??line.reservation.branchId;const lines=groups.get(id)??[];lines.push(line);groups.set(id,lines);}
 return groups;
}
export function holdDeadline(transfers,time,hours,allArrived){
 const pending=transfers.filter(isOpen);
 if(pending.length)return new Date(Math.max(+time,...pending.map(t=>+new Date(t.expectedArrivalAt)))+hours*3600000);
 return allArrived?new Date(+time+hours*3600000):null;
}
export const recipientSnapshot=row=>({address:row.addressRevisions?.[0]?.address??row.deliveryAddress,firstName:row.firstName,lastName:row.lastName??null,phone:row.phone,email:row.email});
// JSONB does not preserve key order. Compare nested values canonically.
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
export const sameSnapshot=(a,b)=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));
export const priceVersion=row=>Math.max(0,...row.items.map(l=>l.adjustments?.[0]?.orderVersion??0));
export function quoteIsCurrent(row,quote,time){const g=row.logistics;return !!(g&&quote&&g.mode!=='PICKUP'&&!g.cancellationRequestedAt&&row.status==='CONFIRMED'&&quote.planVersion===g.version&&quote.priceVersion===priceVersion(row)&&quote.addressVersion===(row.addressRevisions?.[0]?.version??0)&&+new Date(quote.expiresAt)>+time&&BigInt(quote.agreedItemsKopecks)===BigInt(row.agreedItemsKopecks??row.itemsTotalKopecks)&&sameSnapshot(quote.recipientSnapshot,recipientSnapshot(row)));}
export function logisticsView(row,time=new Date()){
 const plan=row.logistics;
 if(!plan)return null;
 const paid=row.payments?.find(p=>p.status==='SUCCEEDED');
 const transfers=plan.transfers??[],open=transfers.filter(isOpen),readyCount=paid?row.items.length:row.items.filter(l=>l.item?.status==='AT_BRANCH'&&(!plan.consolidationBranchId||l.item.branchId===plan.consolidationBranchId)&&!open.some(t=>t.itemId===l.itemId)).length;
 const quote=paid?plan.quotes?.find(q=>q.id===paid.deliveryQuoteId):plan.quotes?.[0],current=!paid&&quoteIsCurrent(row,quote,time),accepted=!!(quote&&(paid||current)&&quote.consent?.accepted===true);
 const closed=['COMPLETED','CANCELLED'].includes(row.status),ready=readyCount===row.items.length&&!open.length&&!(row.issues??[]).some(i=>!i.resolvedAt)&&row.items.every(l=>l.reservation?.status==='ACTIVE'&&l.reservation.phase==='CONFIRMED'&&['NOT_STARTED','CONFIRMED_UNPAID'].includes(l.reservation.paymentState)&&+new Date(l.reservation.expiresAt)>+time);
 const status=closed?row.status:paid?(row.status==='CONFIRMED'?'ASSEMBLED':row.status):plan.cancellationRequestedAt?'CANCELLATION_PENDING':open.length?'COLLECTING':ready?'ASSEMBLED':'PLANNED';
 return {id:plan.id,mode:plan.mode,status,version:plan.version,coordinatorBranchId:plan.coordinatorBranchId,consolidationBranchId:plan.consolidationBranchId,readyCount,itemCount:row.items.length,overdue:open.some(t=>+new Date(t.expectedArrivalAt)<=+time),expectedReadyAt:open.length?new Date(Math.max(...open.map(t=>+new Date(t.expectedArrivalAt)))):null,quote:(quote&&(current||paid))?{id:quote.id,version:quote.version,expiresAt:quote.expiresAt,deliveryKopecks:quote.deliveryKopecks,totalKopecks:quote.totalKopecks,accepted:quote.consent?.accepted??null,shipments:quote.shipments.map(s=>({id:s.id,sourceBranchId:s.sourceBranchId,carrierName:s.carrierName,shippingMethod:s.shippingMethod,deliveryKopecks:s.deliveryKopecks,insuredValueKopecks:s.insuredValueKopecks,expectedDeliveryFrom:s.expectedDeliveryFrom,expectedDeliveryTo:s.expectedDeliveryTo,items:s.items.map(i=>i.orderItemId)}))}:null,readyForPayment:!paid&&row.status==='CONFIRMED'&&!closed&&!plan.cancellationRequestedAt&&ready&&(plan.mode==='PICKUP'||accepted)&&['CARD_ONLINE','SBP'].includes(row.paymentMethod),paymentAvailable:false};
}
