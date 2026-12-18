import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fulfillmentEnabled,assertFulfillmentQa,isTestPayment,pickupActions,shipmentActions,shipmentView,paidShipments} from '../services/fulfillment/fulfillment-policy.js';
import {validateFulfillmentInput} from '../services/fulfillment/fulfillment.service.js';
const env={NODE_ENV:'test',JM_TEST_DB:'1',PAID_FULFILLMENT_ENABLED:'1',COMMERCE_MODE:'qa',ORDERS_ENABLED:true,DATABASE_URL:'postgresql://qa@127.0.0.1:5432/jewelry_market_test',APP_URL:'http://127.0.0.1:3000',HOST:'127.0.0.1'};
test('09.5: fulfillment fails closed outside exact local test target',async t=>{
 const oldNode=process.env.NODE_ENV,oldTest=process.env.JM_TEST_DB;process.env.NODE_ENV='test';process.env.JM_TEST_DB='1';
 t.after(()=>{for(const [k,v] of [['NODE_ENV',oldNode],['JM_TEST_DB',oldTest]])if(v===undefined)delete process.env[k];else process.env[k]=v;});
 assert.equal(fulfillmentEnabled(env),true);
 for(const override of [{NODE_ENV:'production'},{COMMERCE_MODE:'retail'},{PAID_FULFILLMENT_ENABLED:'0'},{ORDERS_ENABLED:false},{DATABASE_URL:env.DATABASE_URL.replace('_test','')},{DATABASE_URL:env.DATABASE_URL.replace('127.0.0.1','remote.test')},{HOST:'0.0.0.0'}])assert.equal(fulfillmentEnabled({...env,...override}),false);
 await assertFulfillmentQa({$queryRaw:async()=>[{name:'jewelry_market_test',address:'127.0.0.1'}]},env);
 await assert.rejects(assertFulfillmentQa({$queryRaw:async()=>[{name:'jewelry_market',address:'127.0.0.1'}]},env));
 await assert.rejects(assertFulfillmentQa({$queryRaw:async()=>[{name:'jewelry_market_test',address:'192.0.2.1'}]},env));
 assert.equal(isTestPayment({provider:'YOOKASSA',providerTest:false}),false);assert.equal(isTestPayment({provider:'YOOKASSA',providerTest:true}),true);
});
test('09.5: shipment projection uses the frozen paid quote and per-shipment history',()=>{
 const s={id:'a',status:'PLANNED',trackingNumber:null},other={id:'b',status:'PLANNED',trackingNumber:null};
 const events=[{shipmentId:'a',orderVersion:2,action:'SHIPMENT_PREPARING'},{shipmentId:'a',orderVersion:4,action:'SHIPMENT_DISPATCHED',trackingNumber:'QA-1'},{shipmentId:'b',orderVersion:5,action:'SHIPMENT_PREPARING'},{shipmentId:'a',orderVersion:6,action:'SHIPMENT_DELIVERED'}];
 assert.equal(shipmentView(s,events).status,'DELIVERED');assert.equal(shipmentView(s,events).trackingNumber,'QA-1');assert.equal(s.status,'PLANNED');
 assert.deepEqual(paidShipments({payments:[{status:'SUCCEEDED',deliveryQuoteId:'paid'}],logistics:{quotes:[{id:'expired-other',shipments:[]},{id:'paid',shipments:[s,other]}]},fulfillmentEvents:events}).map(x=>x.status),['DELIVERED','PREPARING']);
 assert.equal(pickupActions.COMPLETED,undefined);assert.equal(shipmentActions.DELIVERED,undefined);
});
test('09.5: strict operation input never accepts amount, payment evidence or receipt instructions',()=>{
 const base={operationId:'00000000-0000-4000-8000-000000000001',version:1,action:'PICKUP_HANDED_OVER',confirmationCode:'0123456789ABCDEF'};
 assert.deepEqual(validateFulfillmentInput(base),base);
 for(const bad of [{...base,paymentReceived:true},{...base,amountKopecks:'1'},{...base,confirmationCode:'bad'},{...base,action:'SHIPMENT_DELIVERED'},{...base,action:'PICKUP_CODE_REJECTED'}])assert.throws(()=>validateFulfillmentInput(bad),e=>e.status===400);
});
test('09.5: SQL event and item history are immutable and test-target gated',async()=>{
 const sql=await readFile(new URL('../prisma/migrations/20261219090500_paid_order_fulfillment/migration.sql',import.meta.url),'utf8');
 assert.match(sql,/fulfillment_event_immutable/);assert.match(sql,/fulfillment_item_immutable/);assert.match(sql,/current_database\(\)='jewelry_market_test'/);assert.match(sql,/DEFERRABLE INITIALLY DEFERRED/);
 assert.doesNotMatch(sql,/DROP TRIGGER|DROP TABLE|DELETE FROM "Payment"/);
});
