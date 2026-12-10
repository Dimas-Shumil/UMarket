import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {collectionScope,orderOwnerWhere,makeSaleCode,normalizeSaleCode} from '../services/account-policy.js';
import {consumerSnapshot,documentRefs} from '../services/account-history.service.js';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('08.5: purchase scope includes completed paid pickup, purchased fitting and linked ordinary sale only',()=>{
 const scope=collectionScope('customer-a');assert.deepEqual(orderOwnerWhere('customer-a'),{OR:[{customerId:'customer-a'},{accountLink:{is:{customerId:'customer-a'}}}]});
 assert.equal(scope.OR.length,3);assert.deepEqual(scope.OR[0].reservation.is.orderItem.is.order.is.AND,[orderOwnerWhere('customer-a'),{status:'COMPLETED',paymentMethod:{in:['CASH','CARD_PICKUP']}}]);
 assert.deepEqual(scope.OR[1].reservation.is.fittingRequest.is,{customerId:'customer-a',status:'COMPLETED',outcome:'PURCHASED'});
 assert.deepEqual(scope.OR[2],{accountLink:{is:{customerId:'customer-a'}},OR:[{reservationId:null},{reservation:{is:{origin:'EMPLOYEE'}}}]});
});
test('08.5: purchase code format and normalization',()=>{
 const codes=Array.from({length:100},()=>makeSaleCode());assert.equal(new Set(codes).size,100);for(const code of codes){assert.match(code,/^[A-HJ-NP-Z2-9]{20}$/);assert.equal(normalizeSaleCode(code.match(/.{5}/g).join('-').toLowerCase()),code);}
});
test('08.5: explicit historical snapshot projection omits internal and unapproved fields',()=>{
 assert.deepEqual(consumerSnapshot({name:'Ring',sku:'A',metal:'gold',employeeName:'private',uin:'not-approved',photoRefs:['secret'],stones:[{kind:'diamond',quantity:1,internal:'private'}]}),{name:'Ring',sku:'A',metal:'gold',stones:[{kind:'diamond',quantity:1}]});
});
test('08.5: only supported READY PUBLIC documents can be frozen, duplicates excluded',()=>{
 const doc={assetId:'a',kind:'certificate',caption:null,position:0,asset:{state:'READY',access:'PUBLIC',storageKind:'STATIC',mimeType:'image/webp',objectKey:'site/images/test.webp',checksum:'sha'}};
 assert.deepEqual(documentRefs([doc,doc,{...doc,assetId:'b',asset:{...doc.asset,access:'PRIVATE'}},{...doc,assetId:'c',asset:{...doc.asset,state:'DELETING'}},{...doc,assetId:'d',asset:{...doc.asset,objectKey:'../../private.webp'}}]),[{assetId:'a',kind:'certificate',caption:null,position:0,checksum:'sha'}]);
});
test('08.5: live cabinet uses safe DOM, server endpoints, existing order actions and never demo storage',async()=>{
 const ui=await read('site/js/account-live.js'),view=await read('site/js/buyer-order-view.js');assert.doesNotMatch(ui+view,/\.innerHTML\s*=|localStorage|sessionStorage/);assert.match(ui,/account\/overview/);assert.match(ui,/account\/collection\/claim/);assert.match(ui,/auth\/change-password/);assert.match(view,/orders\/'\+row.id\+'\/cancel/);assert.match(view,/delivery\/decision/);
});
