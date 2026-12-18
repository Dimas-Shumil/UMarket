import test from 'node:test';
import assert from 'node:assert/strict';
import {fiscalItems,settlementItems} from '../services/fiscalization/fiscal-items.js';
import {mockRequest,fingerprint,observation,retryPolicy} from '../services/fiscalization/fiscal-policy.js';
const payment={id:'p',currency:'RUB',itemsKopecks:9007199254740993n,deliveryKopecks:101n,amountKopecks:9007199254741094n,items:[{id:'a',paymentId:'p',itemId:'physical-a',branchId:'one',amountKopecks:9007199254740990n,snapshot:{name:'Ring',sku:'A',uin:'123',condition:'USED',private:'ignored'}},{id:'b',paymentId:'p',itemId:'physical-b',branchId:'two',amountKopecks:3n,snapshot:{name:'Ring',sku:'B'}}]};
test('fiscal snapshot uses exact kopecks, separate delivery, preserves unique items and excludes unrelated fields',()=>{
 const lines=fiscalItems(payment);assert.equal(lines.length,3);assert.equal(lines[0].snapshot.uin,'123');assert.equal(lines[0].snapshot.private,undefined);assert.equal(lines[0].snapshot.vat_code,undefined);
 assert.equal(lines.reduce((a,l)=>a+l.amountKopecks,0n),payment.amountKopecks);
 const req=mockRequest(payment,lines);assert.equal(req.amountKopecks,'9007199254741094');assert.equal(req.tax_system_code,undefined);assert.equal(fingerprint(req),fingerprint(mockRequest({...payment,items:[...payment.items].reverse()},fiscalItems({...payment,items:[...payment.items].reverse()}))));
 assert.throws(()=>fiscalItems({...payment,amountKopecks:1n}));assert.throws(()=>fiscalItems({...payment,items:[payment.items[0],payment.items[0]]}));
});
test('partial settlement allocation cannot reuse an already consumed line',()=>{
 const lines=fiscalItems(payment),a=settlementItems(lines,['item:a']),b=settlementItems(lines,['item:b','delivery'],['item:a']);
 assert.equal(a.amountKopecks+b.amountKopecks,payment.amountKopecks);
 assert.throws(()=>settlementItems(lines,['item:a'],['item:a']));assert.throws(()=>settlementItems(lines,['item:a','item:a']));assert.throws(()=>settlementItems(lines,['missing']));
});
test('provider evidence and retry budget are validated independently of payment',()=>{
 const op={id:'x',fingerprint:'abc',currency:'RUB',amountKopecks:1n,createdAt:new Date(0)},r={test:true,operationId:'x',fingerprint:'abc',currency:'RUB',amountKopecks:'1',status:'SUCCEEDED'};
 assert.equal(observation(op,r).status,'SUCCEEDED');
 for(const change of [{test:false},{amountKopecks:'2'},{operationId:'y'},{fingerprint:'bad'},{currency:'USD'},{status:'nonsense'}])assert.equal(observation(op,{...r,...change}).status,'UNKNOWN');
 assert.equal(retryPolicy({attempts:1},op,{maxAttempts:2,window:1000},new Date(999)),'PENDING');assert.equal(retryPolicy({attempts:1},op,{maxAttempts:2,window:1000},new Date(1000)),'MANUAL_REVIEW');
});
