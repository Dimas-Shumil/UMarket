import test from 'node:test';
import assert from 'node:assert/strict';
import { commercePolicy, isolatedPaymentTarget } from '../config/commerce.js';
import { requireCommerce, demoStock } from '../services/commerce.service.js';
import { requireFakePayment, assertFakeDatabase } from '../config/payment.js';
import { attachCommerce } from '../routes/commerce.routes.js';
const base={NODE_ENV:'development',HOST:'127.0.0.1',APP_URL:'http://localhost:3000',DATABASE_URL:'postgresql://qa:local@127.0.0.1:5432/jewelry_market_test?schema=public'};
const fake={...base,COMMERCE_MODE:'qa',PAYMENT_MODE:'fake'};
test('09.1 production fail-closed, development backwards compatible, payment separately disabled',()=>{
 assert.deepEqual(commercePolicy({NODE_ENV:'production'}),{COMMERCE_MODE:'demo',ORDERS_ENABLED:false,FITTINGS_ENABLED:false,CONSULTATIONS_ENABLED:false,PAYMENT_MODE:'disabled'});
 assert.deepEqual(commercePolicy(base),{COMMERCE_MODE:'qa',ORDERS_ENABLED:true,FITTINGS_ENABLED:true,CONSULTATIONS_ENABLED:true,PAYMENT_MODE:'disabled'});
 for(const field of ['ORDERS_ENABLED','FITTINGS_ENABLED','CONSULTATIONS_ENABLED']){
  const env={NODE_ENV:'production',COMMERCE_MODE:'retail',[field]:'1'},cfg=commercePolicy(env);
  for(const key of ['ORDERS_ENABLED','FITTINGS_ENABLED','CONSULTATIONS_ENABLED'])assert.equal(cfg[key],key===field);
  assert.equal(cfg.PAYMENT_MODE,'disabled');
 }
 assert.equal(commercePolicy({NODE_ENV:'production',COMMERCE_MODE:'demo',CONSULTATIONS_ENABLED:'1'}).CONSULTATIONS_ENABLED,true);
 assert.throws(()=>commercePolicy({NODE_ENV:'production',COMMERCE_MODE:'demo',ORDERS_ENABLED:'1'}));
 assert.throws(()=>commercePolicy({NODE_ENV:'production',COMMERCE_MODE:'qa'}));
 assert.throws(()=>commercePolicy({...base,ORDERS_ENABLED:'true'}));
 assert.throws(()=>commercePolicy({...base,PAYMENT_MODE:'yookassa'}));
});
test('09.1 new orders, fittings and consultations are independently gated',()=>{
 const env={...base,ORDERS_ENABLED:'0',FITTINGS_ENABLED:'1',CONSULTATIONS_ENABLED:'0'};
 assert.throws(()=>requireCommerce('orders',env),e=>e.status===503);
 assert.equal(requireCommerce('fittings',env).FITTINGS_ENABLED,true);
 assert.throws(()=>requireCommerce('consultations',env),e=>e.status===503);
});
test('09.1 fake provider only in local QA, no routing override or normal database',async()=>{
 assert.equal(isolatedPaymentTarget(fake),'jewelry_market_test');
 assert.equal(requireFakePayment(fake),'jewelry_market_test');
 for(const env of [{...fake,NODE_ENV:'production'}, {...fake,COMMERCE_MODE:'retail'}, {...fake,HOST:'0.0.0.0'}, {...fake,APP_URL:'https://public.test'}, {...fake,DATABASE_URL:fake.DATABASE_URL.replace('_test','')}, {...fake,DATABASE_URL:fake.DATABASE_URL.replace('127.0.0.1','remote.test')}, {...fake,DATABASE_URL:fake.DATABASE_URL+'&host=remote.test'}])assert.throws(()=>requireFakePayment(env));
 await assertFakeDatabase({$queryRaw:async()=>[{name:'jewelry_market_test',address:'127.0.0.1'}]},fake);
 await assert.rejects(assertFakeDatabase({$queryRaw:async()=>[{name:'jewelry_market',address:'127.0.0.1'}]},fake));
 await assert.rejects(assertFakeDatabase({$queryRaw:async()=>[{name:'jewelry_market_test',address:'192.0.2.1'}]},fake));
});
test('09.1 persisted and legacy demo identities are not tradable',()=>{
 for(const item of [{isDemo:true,sku:'RENAMED'},{sku:'SHOWCASE-V2-01'},{sku:'DEMO-ONE'},{product:{isDemo:true}},{product:{slug:'demo-showcase-v2-one'}}])assert.equal(demoStock(item),true);
 assert.equal(demoStock({sku:'REAL-1',isDemo:false,product:{isDemo:false,slug:'real'}}),false);
});
test('09.1 public capabilities never advertise fake or real online payment',()=>{
 const routes=[];attachCommerce({get:(path,handler)=>routes.push({path,handler})},fake);
 assert.equal(routes.length,1);assert.equal(routes[0].path,'/commerce');
 let payload;routes[0].handler({}, {set:(key,value)=>{assert.equal(key,'Cache-Control');assert.equal(value,'no-store');return {json:v=>{payload=v;}};}});
 assert.deepEqual(payload,{orders:true,fittings:true,consultations:true,onlinePayment:false});
});
