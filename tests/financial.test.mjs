import test from 'node:test';
import assert from 'node:assert/strict';
import {sum,compareProvider,compareBatch,inspectPayment,confirmedPayment,jsonSafe} from '../services/financial/financial-policy.js';
const now=new Date('2026-12-19T00:00:00Z');
const p={id:'p',orderId:'o',providerPaymentId:'ext',shopId:'s',currency:'RUB',status:'SUCCEEDED',version:2,itemsKopecks:10000n,deliveryKopecks:20n,amountKopecks:10020n,items:[{id:'i',amountKopecks:10000n,orderItem:{orderId:'o'}}],logistics:{orderId:'o'},refunds:[],fiscalOperations:[],webhooks:[],reserveUntil:now,events:[{version:2,status:'SUCCEEDED',source:'PROVIDER',reason:'PROVIDER_RESULT',observedProviderId:'ext',observedShopId:'s',observedAmountKopecks:10020n,observedCurrency:'RUB',observedStatus:'SUCCEEDED',createdAt:now}]};
test('financial: BigInt exact above JS safe integer',()=>{assert.equal(sum([{amountKopecks:9007199254740993n},{amountKopecks:7n}]),9007199254741000n);assert.equal(jsonSafe({n:9007199254740993n}).n,'9007199254740993');});
test('financial: provider evidence and local consistency',()=>{assert.equal(confirmedPayment(p,p.events[0]),true);assert.deepEqual(inspectPayment(p,now).foundCodes,[]);const bad={...p,amountKopecks:10021n};assert.ok(inspectPayment(bad,now).foundCodes.includes('PAYMENT_AMOUNT_MISMATCH'));});
test('financial: refund reserved plus successful cannot exceed payment',()=>{const r={amountKopecks:10001n,currency:'RUB',items:[{paymentItemId:'i',lineKey:'i',amountKopecks:10001n}],events:[{status:'UNKNOWN'}]};const found=inspectPayment({...p,refunds:[r]},now).foundCodes;assert.ok(found.includes('REFUND_LIMIT_CONFLICT'));assert.ok(found.includes('REFUND_UNKNOWN'));});
test('financial: queue lease and stale observations',()=>{const found=inspectPayment({...p,syncJob:{status:'PENDING',nextAttemptAt:new Date(+now-600000),leaseUntil:new Date(+now-1000)}},now).foundCodes;assert.ok(found.includes('SYNC_JOB_OVERDUE'));assert.ok(found.includes('SYNC_LEASE_EXPIRED'));});
const l={id:'p',externalId:'e',shopId:'s',provider:'YOOKASSA',mode:'TEST',kind:'PAYMENT',paymentId:'p',amountKopecks:100n,currency:'RUB',status:'PENDING'};
test('financial: compare normalized identity amount state currency',()=>{assert.deepEqual(compareProvider(l,{...l}),[]);assert.deepEqual(compareProvider(l,{...l,shopId:'x',amountKopecks:101n,currency:'USD',status:'SUCCEEDED'}),['PROVIDER_IDENTITY_CONFLICT','PROVIDER_AMOUNT_MISMATCH','PROVIDER_CURRENCY_MISMATCH','PROVIDER_STATUS_CONFLICT']);});
test('financial: incomplete discovery, orphan and duplicate',()=>{assert.deepEqual(compareBatch([l],[]).issues[0].codes,['PROVIDER_INCOMPLETE']);assert.deepEqual(compareBatch([l],[],{complete:true}).issues[0].codes,['PROVIDER_NOT_FOUND']);assert.equal(compareBatch([l],[l,l],{complete:true}).complete,false);assert.deepEqual(compareBatch([],[l],{complete:true}).issues[0].codes,['PROVIDER_ORPHAN_OPERATION']);});
test('financial: read-only page traversal is bounded and does not infer cancellation',async()=>{
 const {inspectProviderPages}=await import('../services/financial/financial-provider-read.js');
 const pages=await inspectProviderPages([l],async cursor=>cursor?{items:[l],nextCursor:null}:{items:[],nextCursor:'two'});
 assert.equal(pages.complete,true);assert.deepEqual(pages.issues,[]);
 const partial=await inspectProviderPages([l],async()=>({items:[],nextCursor:'loop'}));
 assert.equal(partial.complete,false);assert.equal(partial.error,'PROVIDER_INCOMPLETE');
 assert.deepEqual(partial.issues[0].codes,['PROVIDER_INCOMPLETE']);
});
test('financial: normalized YooKassa QA mock payment and refund can be compared',async()=>{
 const {normalizeYooKassaResponse}=await import('../services/payments/yookassa-provider.js');
 const {normalizeRefundResponse}=await import('../services/refunds/yookassa-refund-provider.js');
 const paymentId='00000000-0000-4000-8000-000000000001',orderId='00000000-0000-4000-8000-000000000002',externalId='00000000-0000-4000-8000-000000000003',refundId='00000000-0000-4000-8000-000000000004';
 const normalized=normalizeYooKassaResponse({id:externalId,status:'succeeded',recipient:{account_id:'123'},amount:{currency:'RUB',value:'10.00'},metadata:{payment_id:paymentId,order_id:orderId},test:true,paid:true});
 const local={id:paymentId,provider:'YOOKASSA',shopId:'123',mode:'TEST',kind:'PAYMENT',paymentId,externalId,status:'SUCCEEDED',currency:'RUB',amountKopecks:1000n};
 const observed={provider:'YOOKASSA',shopId:normalized.shopId,mode:normalized.test?'TEST':'LIVE',kind:'PAYMENT',paymentId:normalized.localPaymentId,externalId:normalized.providerPaymentId,status:normalized.status,currency:normalized.currency,amountKopecks:normalized.amountKopecks};
 assert.deepEqual(compareProvider(local,observed),[]);
 const r=normalizeRefundResponse({id:refundId,payment_id:externalId,status:'succeeded',amount:{currency:'RUB',value:'1.00'}},{providerPaymentId:externalId,shopId:'123'},{amountKopecks:100n},refundId);
 const rLocal={provider:'YOOKASSA',shopId:'123',mode:'TEST',kind:'REFUND',paymentId:externalId,externalId:refundId,status:'SUCCEEDED',currency:'RUB',amountKopecks:100n};
 assert.deepEqual(compareProvider(rLocal,{...rLocal,shopId:r.shopId,paymentId:r.paymentId,externalId:r.id,status:r.status,currency:r.currency,amountKopecks:BigInt(r.amountKopecks)}),[]);
});

test('09.8: a duplicate makes absence inconclusive even on the final page',()=>{
 const missing={...l,id:'missing',externalId:'missing'};
 const out=compareBatch([l,missing],[l,l],{complete:true});
 assert.equal(out.complete,false);
 assert.deepEqual(out.issues.find(i=>i.id==='missing').codes,['PROVIDER_INCOMPLETE']);
 assert.ok(!out.issues.some(i=>i.codes.includes('PROVIDER_NOT_FOUND')));
});
