import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {normalizeInput,providerRequest,refundSummary} from '../services/refunds/refund-policy.js';
import {fakeRefundObservation} from '../services/refunds/fake-refund-provider.js';
const paymentId=randomUUID(),line=randomUUID(),op=randomUUID();
const input=(amount='123')=>({operationId:op,paymentId,reason:'QA',items:[{paymentItemId:line,amountKopecks:amount}]});
test('refund amounts and canonical commands use exact BigInt',()=>{
 const x=normalizeInput(input('9007199254740993'));assert.equal(x.amountKopecks,9007199254740993n);
 assert.equal(providerRequest({providerPaymentId:'fake'},x.amountKopecks).amount.value,'90071992547409.93');
 assert.equal(normalizeInput(input()).fingerprint,normalizeInput({...input(),operationId:randomUUID()}).fingerprint);
 assert.notEqual(normalizeInput(input()).fingerprint,normalizeInput(input('124')).fingerprint);
});
test('reject invalid amounts, duplicated lines and unexpected fields',()=>{
 for(const amount of ['0','-1','1.2','01','9223372036854775808',123,null])assert.throws(()=>normalizeInput(input(amount)));
 assert.throws(()=>normalizeInput({...input(),items:[...input().items,...input().items]}));
 assert.throws(()=>normalizeInput({...input(),status:'SUCCEEDED'}));
});
test('unknown and pending reserve budget; canceled releases only financial budget',()=>{
 const p={id:paymentId,amountKopecks:1000n,deliveryKopecks:100n,items:[{id:line,amountKopecks:900n}],refunds:['SUCCEEDED','UNKNOWN','CANCELLED'].map(status=>({id:randomUUID(),amountKopecks:200n,items:[{paymentItemId:line,amountKopecks:200n}],events:[{status}]}))};
 const r=refundSummary(p,{lines:true});assert.equal(r.returnedKopecks,'200');assert.equal(r.pendingKopecks,'200');assert.equal(r.availableKopecks,'600');assert.equal(r.lines[0].availableKopecks,'500');assert.equal(r.lines[1].availableKopecks,'100');
});
test('scope totals do not expose allocations belonging to another branch or shipping',()=>{
 const p={amountKopecks:900n,items:[{id:line,amountKopecks:300n}],refunds:[{id:op,amountKopecks:500n,items:[{paymentItemId:null,amountKopecks:400n},{paymentItemId:line,amountKopecks:100n}],events:[{status:'SUCCEEDED'}]}]};
 const r=refundSummary(p,{allowedItems:new Set([line])});assert.equal(r.paidKopecks,'300');assert.equal(r.returnedKopecks,'100');assert.equal(r.history[0].amountKopecks,'100');assert.equal(r.lines,undefined);
});
test('fake provider uses one stable identity and exact amount',()=>{
 const r={id:op,amountKopecks:100n},p={provider:'FAKE',providerPaymentId:'fake:'+paymentId,shopId:'fake-qa'};
 assert.equal(fakeRefundObservation(r,p,'PENDING').id,fakeRefundObservation(r,p).id);
 assert.equal(fakeRefundObservation(r,p).amountKopecks,'100');assert.throws(()=>fakeRefundObservation(r,{...p,provider:'YOOKASSA'}));
});
