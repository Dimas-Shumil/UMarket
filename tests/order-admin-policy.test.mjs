import test from 'node:test';
import assert from 'node:assert/strict';
import { canBranch,coordinates,canManage,offlinePickup,currentPrice,orderHoldHours,terminalOrder } from '../services/order-admin-policy.js';
import { pricePreview } from '../services/order-price.service.js';
import { confirmationDeadline } from '../services/order-policy.js';
const owner={id:'owner',role:'OWNER'},staff={id:'staff',role:'STAFF'},manager={id:'manager',role:'MANAGER'},ids=new Set(['a']);
const row={version:3,fulfillmentMethod:'PICKUP',paymentMethod:'CASH',pickupBranchId:'a',items:[{id:'one',sourceBranchId:'a',unitPriceKopecks:10000n,item:{branchId:'a',priceKopecks:9500n,version:2},adjustments:[]}]};
const settings={version:2,staffDiscountLimitBps:500,managerDiscountLimitBps:1500,pickupHours:48,deferredOrderHours:48,purchaseHours:2};
const request=(discountValue,reason='Согласовано')=>({lines:[{lineId:'one',discountMode:'percent',discountValue,reason}]});
test('08.2: responsible branch, manager rights and source isolation',()=>{
 assert.equal(coordinates(staff,ids,row),true);assert.equal(canManage(staff,ids,row),false);assert.equal(canManage(manager,ids,row),true);assert.equal(canBranch(staff,ids,'b'),false);assert.equal(canBranch(owner,ids,'b'),true);
 assert.equal(coordinates(manager,ids,{...row,fulfillmentMethod:'SHIPPING'}),false);assert.equal(coordinates(owner,ids,{...row,fulfillmentMethod:'SHIPPING'}),true);
 assert.equal(terminalOrder('COMPLETED'),true);assert.equal(terminalOrder('READY_FOR_PICKUP'),false);
});
test('08.2: pickup eligibility and deferred hold never start online payment window',()=>{
 assert.equal(offlinePickup(row),true);assert.equal(orderHoldHours(row,{...settings,deferredOrderHours:36}),48);
 for(const r of [{...row,paymentMethod:'SBP'},{...row,fulfillmentMethod:'SHIPPING'},{...row,items:[{...row.items[0],item:{branchId:'b'}}]}]){assert.equal(offlinePickup(r),false);assert.equal(orderHoldHours(r,{...settings,deferredOrderHours:36}),36);}
});
test('08.2: price snapshot, integer precision and no compounding discounts',()=>{
 const quote=pricePreview(row,staff,settings,request('500'));assert.equal(quote.totalKopecks,'9025');assert.equal(quote.lines[0].baseKopecks,'9500');assert.equal(quote.lines[0].discountKopecks,'475');
 assert.equal(pricePreview(row,staff,settings,request('501')),null);assert.equal(pricePreview(row,staff,settings,request('500','')),null);
 const repeat={...row,items:[{...row.items[0],adjustments:[{newPriceKopecks:9025n}]}]};assert.equal(currentPrice(repeat.items[0]),9025n);assert.equal(pricePreview(repeat,staff,settings,request('500')).totalKopecks,'9025');
 assert.equal(pricePreview({...row,items:[{...row.items[0],item:{...row.items[0].item,priceKopecks:12000n}}]},staff,settings,request('0')).totalKopecks,'10000');
 assert.equal(pricePreview(row,staff,settings,{lines:[]}),null);
});
test('08.2: editable pending cap remains bounded to 72 hours',()=>{
 const branch={timezone:'UTC',hours:[{weekday:4,opensAt:new Date('1970-01-01T10:00:00Z'),closesAt:new Date('1970-01-01T20:00:00Z')}]};const start=new Date('2026-12-10T08:00:00Z');
 assert.equal(confirmationDeadline(start,[branch],30,1),null);assert.equal(confirmationDeadline(start,[branch],30,3).toISOString(),'2026-12-10T10:30:00.000Z');assert.equal(confirmationDeadline(start,[branch],30,73),null);
});
