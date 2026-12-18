import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { paymentSnapshot, paymentHoldState, observationEvent, terminalPayment } from '../services/payment-policy.js';
import { createFakeProvider } from '../services/payments/fake-provider.js';
import { MAX_KOPECKS } from '../services/order-logistics-policy.js';
const time=new Date('2026-12-15T12:00:00Z'), deadline=new Date(+time+3600000);
const env={NODE_ENV:'development',HOST:'127.0.0.1',APP_URL:'http://localhost:3000',DATABASE_URL:'postgresql://qa:local@127.0.0.1:5432/jewelry_market_test',COMMERCE_MODE:'qa',PAYMENT_MODE:'fake'};
function row(){return {id:'order',status:'CONFIRMED',version:3,currency:'RUB',paymentMethod:'CARD_ONLINE',fulfillmentMethod:'PICKUP',pickupBranchId:'branch',reserveUntil:deadline,itemsTotalKopecks:10000n,agreedItemsKopecks:null,firstName:'QA',lastName:null,phone:'test',email:'qa@example.test',deliveryAddress:null,addressRevisions:[],issues:[],logistics:{id:'plan',mode:'PICKUP',version:1,coordinatorBranchId:'branch',consolidationBranchId:'branch',transfers:[],quotes:[]},items:[{id:'line',itemId:'item',unitPriceKopecks:10000n,adjustments:[],item:{id:'item',status:'AT_BRANCH',branchId:'branch',branch:{active:true},currency:'RUB',priceKopecks:10000n,product:{status:'PUBLISHED',isDemo:false},transfers:[]},reservation:{status:'ACTIVE',phase:'CONFIRMED',origin:'ORDER',purpose:'PURCHASE',branchId:'branch',expiresAt:deadline,paymentState:'NOT_STARTED'}}]};}
function shipping(){const r=row();r.fulfillmentMethod='SHIPPING';r.paymentMethod='SBP';r.pickupBranchId=null;r.deliveryAddress={city:'QA'};r.logistics.mode='SPLIT_SHIPPING';r.logistics.consolidationBranchId=null;r.logistics.quotes=[{id:'quote',version:1,planVersion:1,priceVersion:0,addressVersion:0,expiresAt:deadline,agreedItemsKopecks:10000n,deliveryKopecks:500n,totalKopecks:10500n,recipientSnapshot:{address:r.deliveryAddress,firstName:r.firstName,lastName:r.lastName,phone:r.phone,email:r.email},consent:{accepted:true},shipments:[]}];return r;}
const payment=(scenario,amount=10000n)=>{const id=randomUUID();return {id,provider:'FAKE',shopId:'fake-qa',providerPaymentId:`fake:${id}`,amountKopecks:amount,currency:'RUB',scenario};};
test('09.1 snapshot uses server prices, pickup free, accepted shipping quote',()=>{
 const pickup=paymentSnapshot(row(),time);assert.equal(pickup.amountKopecks,10000n);assert.equal(pickup.deliveryKopecks,0n);assert.equal(pickup.deliveryQuoteId,null);
 const s=paymentSnapshot(shipping(),time);assert.equal(s.amountKopecks,10500n);assert.equal(s.deliveryQuoteId,'quote');assert.equal(s.planVersion,1);
 const r=row();r.items[0].item.priceKopecks=9000n;assert.equal(paymentSnapshot(r,time),null);
 r.items[0].adjustments=[{orderVersion:4,newPriceKopecks:8500n,catalogPriceKopecks:9000n,baseKopecks:9000n}];r.agreedItemsKopecks=8500n;r.version=4;
 assert.equal(paymentSnapshot(r,time).itemsKopecks,8500n);assert.equal(paymentSnapshot(r,time).priceVersion,4);
 r.items[0].item.priceKopecks=8000n;assert.equal(paymentSnapshot(r,time),null);
});
test('09.1 rejects stale address, plan, price, recipient, consent and overflow',()=>{
 for(const mutate of [r=>r.addressRevisions=[{version:1,address:{city:'other'}}],r=>r.logistics.version++,r=>r.logistics.quotes[0].priceVersion++,r=>r.email='changed@example.test',r=>r.logistics.quotes[0].consent.accepted=false,r=>r.logistics.quotes[0].expiresAt=time,r=>r.logistics.quotes[0].totalKopecks=1n]){const r=shipping();mutate(r);assert.equal(paymentSnapshot(r,time),null);}
 const r=shipping();r.items[0].unitPriceKopecks=MAX_KOPECKS;r.items[0].item.priceKopecks=MAX_KOPECKS;r.itemsTotalKopecks=MAX_KOPECKS;r.logistics.quotes[0].agreedItemsKopecks=MAX_KOPECKS;r.logistics.quotes[0].totalKopecks=MAX_KOPECKS+500n;assert.equal(paymentSnapshot(r,time),null);
});
test('09.1 rejects unconfirmed, expired, demo, transferred, unsafe and offline-only orders',()=>{
 for(const mutate of [r=>r.status='PENDING_CONFIRMATION',r=>r.reserveUntil=time,r=>r.items[0].reservation.expiresAt=time,r=>r.items[0].reservation.paymentState='UNKNOWN',r=>r.items[0].reservation.status='EXPIRED',r=>r.items[0].item.isDemo=true,r=>r.items[0].item.product.isDemo=true,r=>r.items[0].item.branch.active=false,r=>r.items[0].item.branchId='other',r=>r.items[0].item.transfers=[{status:'IN_TRANSIT'}],r=>r.logistics.cancellationRequestedAt=time,r=>r.issues=[{resolvedAt:null}],r=>r.paymentMethod='CASH']){const r=row();mutate(r);assert.equal(paymentSnapshot(r,time),null);}
});
test('09.1 fake provider success, refusal, pending, recovery, duplicate and mismatch',async()=>{
 const provider=createFakeProvider(env);
 for(const [scenario,first,last] of [['success','SUCCEEDED','SUCCEEDED'],['decline','CANCELLED','CANCELLED'],['delayed','PENDING','SUCCEEDED'],['unknown','UNKNOWN','UNKNOWN'],['duplicate','SUCCEEDED','SUCCEEDED'],['amount_mismatch','UNKNOWN','UNKNOWN']]){
  const p=payment(scenario),a=await provider.submit(p),b=await provider.get(p);
  assert.equal(observationEvent(p,a).status,first);assert.equal(observationEvent(p,b).status,last);
  if(scenario==='duplicate')assert.deepEqual(a,b);
  if(scenario==='amount_mismatch')assert.equal(observationEvent(p,a).reason,'MISMATCH');
 }
 const lost=payment('lost_response');await assert.rejects(provider.submit(lost));assert.equal(observationEvent(lost,null).status,'UNKNOWN');assert.equal(observationEvent(lost,await createFakeProvider(env).get(lost)).status,'SUCCEEDED');
});
test('09.1 provider evidence binds payment ID, shop, amount and currency',async()=>{
 const p=payment('success'),e=await createFakeProvider(env).submit(p);
 for(const diff of [{providerPaymentId:'wrong'},{shopId:'other'},{amountKopecks:1n},{currency:'USD'}]){const r=observationEvent(p,{...e,...diff});assert.equal(r.status,'UNKNOWN');assert.equal(r.reason,'MISMATCH');}
 assert.equal(observationEvent(p,{...e,amountKopecks:'10000'}).source,'TRANSPORT');
 assert.equal(observationEvent(p,e).status,'SUCCEEDED');
 assert.deepEqual(['CREATED','SUBMITTING','PENDING','UNKNOWN','SUCCEEDED','CANCELLED'].map(paymentHoldState),['PENDING','PENDING','PENDING','UNKNOWN','SUCCEEDED','CONFIRMED_UNPAID']);
 assert.equal(terminalPayment('SUCCEEDED'),true);assert.equal(terminalPayment('CANCELLED'),true);assert.equal(terminalPayment('UNKNOWN'),false);
});
