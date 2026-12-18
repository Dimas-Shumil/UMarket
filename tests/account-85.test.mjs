import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {collectionScope,orderOwnerWhere,makeSaleCode,normalizeSaleCode} from '../services/account-policy.js';
import {consumerSnapshot,documentRefs} from '../services/account-history.service.js';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('08.5: purchase scope includes completed paid pickup, purchased fitting and linked ordinary sale only',()=>{
 const scope=collectionScope('customer-a');assert.deepEqual(orderOwnerWhere('customer-a'),{OR:[{customerId:'customer-a'},{accountLink:{is:{customerId:'customer-a'}}}]});
 assert.equal(scope.OR.length,4);assert.deepEqual(scope.OR[0].reservation.is.orderItem.is.order.is.AND,[orderOwnerWhere('customer-a'),{status:'COMPLETED',paymentMethod:{in:['CASH','CARD_PICKUP']}}]);
 assert.deepEqual(scope.OR[1].reservation.is.fittingRequest.is,{customerId:'customer-a',status:'COMPLETED',outcome:'PURCHASED'});
 assert.deepEqual(scope.OR[2],{accountLink:{is:{customerId:'customer-a'}},OR:[{reservationId:null},{reservation:{is:{origin:'EMPLOYEE'}}}]});
 assert.deepEqual(scope.OR[3],{paymentMethod:'PREPAID',fulfillmentItem:{isNot:null},reservation:{is:{orderItem:{is:{order:{is:orderOwnerWhere('customer-a')}}}}}});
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

// 08.6.5: account-wide document projection, not a mutation of history.
const {documentPage,listDocuments}=await import('../services/account-documents.service.js');
const documentLink=(id,assetId='shared',overrides={})=>({id,assetId,kind:'certificate',caption:id,checksum:'sha',asset:{state:'READY',checksum:'sha'},...overrides});
const orderLink=(id,orderItemId,assetId,overrides)=>documentLink(id,assetId,{orderItemId,...overrides});
const saleLink=(id,orderItemId,assetId,overrides)=>documentLink(id,assetId,{sale:{reservation:orderItemId?{orderItem:{id:orderItemId}}:null},...overrides});
const pageQuery=(page=1,limit=20)=>({page,limit});
const ids=page=>page.rows.map(x=>x.id);
test('08.6.5: same order line and asset deduplicate in favor of valid sale link',()=>{
 const orders=[orderLink('o1','line1','shared'),orderLink('o2','line1','old-only')],sales=[saleLink('s1','line1','shared'),saleLink('s2','line1','sale-only')];
 const before=structuredClone([orders,sales]);const result=documentPage(orders,sales,pageQuery());
 assert.equal(result.total,3);assert.deepEqual(ids(result),['o2','s1','s2']);assert.deepEqual([orders,sales],before);
 assert.deepEqual(result.rows[1],{id:'s1',kind:'certificate',caption:'s1',url:'/api/account/documents/s1/download'});
});
test('08.6.5: same asset across distinct order lines and independent sales stays separate',()=>{
 const orders=[orderLink('o1','line1'),orderLink('o2','line2')],sales=[saleLink('s1','line1'),saleLink('s2','line2'),saleLink('s3',null),saleLink('s4',null)];
 const result=documentPage(orders,sales,pageQuery());assert.equal(result.total,4);assert.deepEqual(ids(result),['s1','s2','s3','s4']);
});
test('08.6.5: invalid links excluded before counting, valid order fallback retained',()=>{
 const orders=[orderLink('o1','line1'),orderLink('o2','line2','shared',{asset:{state:'DELETING',checksum:'sha'}}),orderLink('o3','line3','shared',{asset:null})];
 const sales=[saleLink('s1','line1','shared',{checksum:'different'}),saleLink('s2','line2','shared',{asset:{state:'DELETING',checksum:'sha'}}),saleLink('s3','line3')];
 const result=documentPage(orders,sales,pageQuery());assert.equal(result.total,2);assert.deepEqual(ids(result),['o1','s3']);
});
test('08.6.5: stable pages and total after cross-layer deduplication',()=>{
 const orders=[orderLink('o1','line1'),orderLink('o2','line2'),orderLink('o3','line3')],sales=[saleLink('s1','line1'),saleLink('s2',null)];
 for(const [page,expected] of [[1,['o2','o3']],[2,['s1','s2']],[3,[]]]){const result=documentPage(orders,sales,pageQuery(page,2));assert.equal(result.total,4);assert.equal(result.page,page);assert.equal(result.limit,2);assert.deepEqual(ids(result),expected);}
 assert.deepEqual(documentPage([],[],pageQuery()),{total:0,page:1,limit:20,rows:[]});
});
test('08.6.5: document query reuses owner scopes and reads one consistent snapshot',async()=>{
 let queries=0;const customer='buyer-a';const model=(where,rows)=>({findMany:async args=>{queries++;assert.deepEqual(args.where,where);assert.deepEqual(args.orderBy,{id:'asc'});assert.equal(args.skip,undefined);assert.equal(args.take,undefined);assert.deepEqual(args.select.asset,{select:{state:true,checksum:true}});return rows;}});
 const tx={orderItemDocument:model({orderItem:{order:{is:orderOwnerWhere(customer)}},asset:{state:'READY'}},[orderLink('o1','line1')]),offlineSaleDocument:model({sale:{is:collectionScope(customer)},asset:{state:'READY'}},[saleLink('s1','line1')])};
 const db={$transaction:async(fn,opts)=>{assert.deepEqual(opts,{isolationLevel:'RepeatableRead'});return fn(tx);}};
 const result=await listDocuments(db,customer,pageQuery());assert.equal(queries,2);assert.equal(result.total,1);assert.deepEqual(ids(result),['s1']);
});
