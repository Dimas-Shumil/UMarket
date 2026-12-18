import { demoStock } from './commerce.service.js';
import { canReleaseReservation } from './reservation-policy.js';
import { logisticsView, priceVersion, quoteIsCurrent, recipientSnapshot, MAX_KOPECKS } from './order-logistics-policy.js';
import { currentPrice } from './order-admin-policy.js';
import { saleBase } from './sales-policy.js';
export const terminalPayment = status => ['SUCCEEDED','CANCELLED'].includes(status);
export const providerStatuses = Object.freeze(['PENDING','UNKNOWN','SUCCEEDED','CANCELLED']);
export const paymentHoldState = status => ({ CREATED:'PENDING', SUBMITTING:'PENDING', PENDING:'PENDING', UNKNOWN:'UNKNOWN', SUCCEEDED:'SUCCEEDED', CANCELLED:'CONFIRMED_UNPAID' })[status];
export function paymentSnapshot(row,time) {
  const plan=row?.logistics;
  if (!row || row.status!=='CONFIRMED' || row.currency!=='RUB' || !row.reserveUntil || row.reserveUntil<=time || !plan || !row.items.length ||
      !logisticsView(row,time)?.readyForPayment || row.items.some(l=>{
        const i=l.item,r=l.reservation,a=l.adjustments?.[0];
        return !i || !r || demoStock(i) || i.product?.status==='ARCHIVED' || !i.branch?.active || i.status!=='AT_BRANCH' ||
          r.origin!=='ORDER' || r.purpose!=='PURCHASE' || r.phase!=='CONFIRMED' || r.status!=='ACTIVE' || r.branchId!==i.branchId ||
          !canReleaseReservation(r.paymentState) || r.expiresAt<=time || i.transfers?.length || i.currency!=='RUB' ||
          typeof i.priceKopecks!=='bigint' || i.priceKopecks<=0n || typeof l.unitPriceKopecks!=='bigint' ||
          (a ? a.catalogPriceKopecks!==i.priceKopecks || a.baseKopecks!==saleBase(i.priceKopecks,l.unitPriceKopecks) : saleBase(i.priceKopecks,l.unitPriceKopecks)!==l.unitPriceKopecks) ||
          typeof currentPrice(l)!=='bigint' || currentPrice(l)<=0n || currentPrice(l)>i.priceKopecks;
      })) return null;
  const items=row.items.reduce((sum,l)=>sum+currentPrice(l),0n);
  if (items!==(row.agreedItemsKopecks??row.itemsTotalKopecks) || items<=0n || items>MAX_KOPECKS) return null;
  let quote=null, delivery=0n;
  if (row.fulfillmentMethod==='PICKUP') {
    if (plan.mode!=='PICKUP' || plan.consolidationBranchId!==row.pickupBranchId || row.items.some(l=>l.item.branchId!==row.pickupBranchId)) return null;
  } else if (row.fulfillmentMethod==='SHIPPING') {
    quote=plan.quotes?.[0];
    if (!quoteIsCurrent(row,quote,time) || quote.consent?.accepted!==true || typeof quote.deliveryKopecks!=='bigint' || quote.deliveryKopecks<0n || quote.totalKopecks!==items+quote.deliveryKopecks) return null;
    delivery=quote.deliveryKopecks;
  } else return null;
  if (items+delivery>MAX_KOPECKS) return null;
  return { method:row.paymentMethod,currency:row.currency,itemsKopecks:items,deliveryKopecks:delivery,amountKopecks:items+delivery,
    orderVersion:row.version,priceVersion:priceVersion(row),addressVersion:row.addressRevisions?.[0]?.version??0,planVersion:plan.version,
    logisticsId:plan.id,deliveryQuoteId:quote?.id??null,recipientSnapshot:recipientSnapshot(row),reserveUntil:row.reserveUntil };
}
// A provider response is evidence, not an instruction to assign a status.
export function observationEvent(payment,observation) {
  const o=observation;
  const text=v=>typeof v==='string' && v.length>0 && v.length<=256;
  if (!o || !text(o.eventId) || !text(o.providerPaymentId) || !text(o.shopId) || !text(o.currency) || !providerStatuses.includes(o.status) ||
      typeof o.amountKopecks!=='bigint' || o.amountKopecks<0n || o.amountKopecks>MAX_KOPECKS) return {status:'UNKNOWN',source:'TRANSPORT',reason:'TRANSPORT_ERROR'};
  const matched=o.providerPaymentId===payment.providerPaymentId && o.shopId===payment.shopId && o.currency===payment.currency && o.amountKopecks===payment.amountKopecks;
  return {status:matched?o.status:'UNKNOWN',source:'PROVIDER',reason:matched?'PROVIDER_RESULT':'MISMATCH',providerEventId:o.eventId,
    observedProviderId:o.providerPaymentId,observedShopId:o.shopId,observedStatus:o.status,observedAmountKopecks:o.amountKopecks,observedCurrency:o.currency};
}
