export const sum=rows=>rows.reduce((n,r)=>n+BigInt(r.amountKopecks),0n);
export const latest=rows=>rows?.[0];
export const jsonSafe=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
export const terminal=s=>['SUCCEEDED','CANCELLED'].includes(s);
export const confirmedPayment=(p,e)=>!!(e&&p.status==='SUCCEEDED'&&e.status==='SUCCEEDED'&&e.source==='PROVIDER'&&e.reason==='PROVIDER_RESULT'&&e.observedProviderId===p.providerPaymentId&&e.observedShopId===p.shopId&&e.observedAmountKopecks===p.amountKopecks&&e.observedCurrency===p.currency&&e.observedStatus==='SUCCEEDED'&&(p.provider!=='YOOKASSA'||e.observedTest===p.providerTest&&e.observedPaid===true&&e.observedOrderId===p.orderId&&e.observedLocalPaymentId===p.id));
export const codes=[
 'PAYMENT_AMOUNT_MISMATCH','PAYMENT_EVENT_CONFLICT','PAYMENT_UNKNOWN','PAYMENT_IDENTITY_CONFLICT','PAYMENT_CURRENCY_MISMATCH','PAYMENT_STATUS_CONFLICT',
 'REFUND_LIMIT_CONFLICT','REFUND_ALLOCATION_MISMATCH','REFUND_UNKNOWN','REFUND_EVIDENCE_CONFLICT','FULFILLMENT_CONFLICT','FISCAL_EVENT_CONFLICT','FISCAL_PENDING',
 'SYNC_JOB_OVERDUE','SYNC_LEASE_EXPIRED','SYNC_REVIEW_REQUIRED','PAYMENT_EXPIRED','OBSERVATION_STALE','DELIVERY_CONFLICT'
];
// A captured historical observation is never presented as a fresh provider read.
export function inspectPayment(p,now){
 const found=new Set(),add=(code,condition)=>{if(condition)found.add(code);};
 const e=latest(p.events), refunds=p.refunds, active=refunds.filter(r=>latest(r.events)?.status!=='CANCELLED');
 add('PAYMENT_AMOUNT_MISMATCH',sum(p.items)!==p.itemsKopecks||p.itemsKopecks+p.deliveryKopecks!==p.amountKopecks||e?.observedAmountKopecks!=null&&e.observedAmountKopecks!==p.amountKopecks);
 add('PAYMENT_EVENT_CONFLICT',!e||e.version!==p.version||e.status!==p.status||p.status==='SUCCEEDED'&&!confirmedPayment(p,e));
 add('PAYMENT_UNKNOWN',['UNKNOWN','SUBMITTING'].includes(p.status));
 add('PAYMENT_EXPIRED',!terminal(p.status)&&+p.reserveUntil<=+now);
 add('PAYMENT_IDENTITY_CONFLICT',e?.observedProviderId!=null&&p.providerPaymentId!=null&&e.observedProviderId!==p.providerPaymentId||e?.observedShopId!=null&&e.observedShopId!==p.shopId||e?.observedOrderId!=null&&e.observedOrderId!==p.orderId||e?.observedLocalPaymentId!=null&&e.observedLocalPaymentId!==p.id);
 add('PAYMENT_CURRENCY_MISMATCH',e?.observedCurrency!=null&&e.observedCurrency!==p.currency);
 add('PAYMENT_STATUS_CONFLICT',terminal(p.status)&&terminal(e?.observedStatus)&&p.status!==e.observedStatus);
 add('OBSERVATION_STALE',!terminal(p.status)&&(!e||+now-+e.createdAt>3600000));
 add('DELIVERY_CONFLICT',p.deliveryQuoteId!=null&&(!p.deliveryQuote||p.deliveryQuote.deliveryKopecks!==p.deliveryKopecks||p.deliveryQuote.logisticsId!==p.logisticsId)||p.logistics?.orderId!==p.orderId);
 add('REFUND_LIMIT_CONFLICT',sum(active)>p.amountKopecks);
 const allocations=new Map();
 for(const r of refunds){
  const re=latest(r.events),i=r.providerIdentity;
  add('REFUND_UNKNOWN',!re||['UNKNOWN','SUBMITTING'].includes(re.status));
  add('REFUND_ALLOCATION_MISMATCH',sum(r.items)!==r.amountKopecks||r.currency!==p.currency||!confirmedPayment(p,e));
  if(re?.status==='SUCCEEDED')add('REFUND_EVIDENCE_CONFLICT',!i||i.provider!==p.provider||i.shopId!==p.shopId||i.providerRefundId!==re.providerRefundId||re.observation?.id!==i.providerRefundId||re.observation?.shopId!==p.shopId||re.observation?.paymentId!==p.providerPaymentId||re.observation?.amountKopecks!==String(r.amountKopecks)||re.observation?.currency!==r.currency||re.observation?.status!=='SUCCEEDED');
  for(const line of r.items){
   const key=line.paymentItemId??'DELIVERY', target=p.items.find(x=>x.id===key);
   add('REFUND_ALLOCATION_MISMATCH',key!=='DELIVERY'&&!target||line.lineKey!==key);
   if(re?.status!=='CANCELLED')allocations.set(key,(allocations.get(key)??0n)+line.amountKopecks);
  }
 }
 for(const [key,value] of allocations)add('REFUND_LIMIT_CONFLICT',value>(key==='DELIVERY'?p.deliveryKopecks:p.items.find(i=>i.id===key)?.amountKopecks??0n));
 for(const pi of p.items){
  const f=pi.fulfillmentItem;
  add('FULFILLMENT_CONFLICT',pi.orderItem?.orderId!==p.orderId||!!f&&(!confirmedPayment(p,e)||f.orderItemId!==pi.orderItemId||f.event?.paymentId!==p.id||f.event?.orderId!==p.orderId||f.sale?.itemId!==pi.itemId||f.sale?.priceKopecks!==pi.amountKopecks||f.sale?.paymentMethod!=='PREPAID'||f.sale?.currency!==p.currency));
 }
 for(const op of p.fiscalOperations){
  const fe=latest(op.events);
  add('FISCAL_EVENT_CONFLICT',!confirmedPayment(p,e)||op.sourceEvent?.paymentId!==p.id||op.sourceEvent?.status!=='SUCCEEDED'||op.sourceEvent?.source!=='PROVIDER'||op.sourceEvent?.reason!=='PROVIDER_RESULT'||op.amountKopecks!==p.amountKopecks||op.currency!==p.currency||sum(op.items)!==op.amountKopecks||fe?.version!==op.version||fe?.status!==op.status||op.test!==true);
  add('FISCAL_PENDING',op.status!=='SUCCEEDED');
  for(const line of op.items){const pi=p.items.find(i=>i.id===line.paymentItemId);add('FISCAL_EVENT_CONFLICT',line.paymentItemId!=null?(!pi||pi.amountKopecks!==line.amountKopecks):line.amountKopecks!==p.deliveryKopecks);}

 }
 const jobs=[p.syncJob,...p.webhooks,...refunds.map(r=>r.job),...p.fiscalOperations.map(f=>f.job)].filter(Boolean);
 for(const j of jobs){
  const pending=!['DONE','MANUAL_REVIEW'].includes(j.status);
  add('SYNC_JOB_OVERDUE',pending&&+now-+j.nextAttemptAt>300000);
  add('SYNC_LEASE_EXPIRED',!!j.leaseUntil&&+j.leaseUntil<=+now);
  add('SYNC_REVIEW_REQUIRED',j.status==='MANUAL_REVIEW'||j.reviewRequired||j.manualReviewRequired);
 }
 return {checkedCodes:codes,foundCodes:[...found].sort()};
}
// Pure comparison of normalized, isolated observations; no transport or mutation.
export function compareProvider(local,external){
 if(!external)return ['PROVIDER_NOT_FOUND'];
 const result=[];
 if(local.externalId!==external.externalId||local.shopId!==external.shopId||local.provider!==external.provider||local.mode!==external.mode||local.paymentId!==external.paymentId)result.push('PROVIDER_IDENTITY_CONFLICT');
 if(typeof external.amountKopecks!=='bigint'||local.amountKopecks!==external.amountKopecks)result.push('PROVIDER_AMOUNT_MISMATCH');
 if(local.currency!==external.currency)result.push('PROVIDER_CURRENCY_MISMATCH');
 if(local.status!==external.status)result.push('PROVIDER_STATUS_CONFLICT');
 return result;
}
export function compareBatch(local,external,{complete=false}={}){
 const key=r=>JSON.stringify([r.provider,r.shopId,r.mode,r.kind,r.externalId]);
 const by=new Map(),duplicates=new Set();
 for(const r of external){const k=key(r);if(by.has(k))duplicates.add(k);else by.set(k,r);}
 const known=new Set(local.filter(r=>r.externalId).map(key));
 const reliableComplete=complete&&!duplicates.size;
 return {complete:reliableComplete,issues:[...duplicates].map(()=>({codes:['PROVIDER_DUPLICATE_ID']})).concat(local.flatMap(r=>{
  if(!r.externalId)return [{id:r.id,codes:['PROVIDER_IDENTITY_UNKNOWN']}];
  const k=key(r);if(duplicates.has(k))return [];
  const e=by.get(k);const codes=e?compareProvider(r,e):reliableComplete?['PROVIDER_NOT_FOUND']:['PROVIDER_INCOMPLETE'];
  return codes.length?[{id:r.id,codes}]:[];
 }),external.filter(r=>!known.has(key(r))&&!duplicates.has(key(r))).map(()=>({codes:['PROVIDER_ORPHAN_OPERATION']})))};
}
