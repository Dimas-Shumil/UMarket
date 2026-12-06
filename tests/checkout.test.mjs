import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkoutSummary,quote,readQuote,saveQuote,priceChanges,pickupPlan,validateCheckout,paymentStates} from '../site/js/checkout-model.js';
import {catalogPreview} from '../services/catalog-preview.service.js';
const data=catalogPreview({NODE_ENV:'development'}),ids=['honey-ring','hoop-earrings'];
const valid={firstName:'Анна',lastName:'Тестова',phone:'+7 (900) 000-00-00',email:'demo@example.com',method:'pickup',branch:'demo-1',consent:true};
test('checkout: demo only, unique items, integer price and blocked states',()=>{
 const s=checkoutSummary([...ids,ids[0]],data);assert.equal(s.total,13150000);assert.equal(s.items.length,2);assert.equal(s.allowed,true);
 for(const bad of [[],['missing'],['honey-ring','classic-watch']])assert.equal(checkoutSummary(bad,data).allowed,false);
 assert.equal(checkoutSummary(ids,{...data,demo:false}).allowed,false);assert.equal(checkoutSummary(ids,{...data,ready:false}).allowed,false);
});
test('checkout: quote contains only IDs and prices, checks changed price',()=>{
 let raw;const storage={setItem(_k,v){raw=v;},getItem(){return raw;}};const s=checkoutSummary(ids,data);saveQuote(storage,s);const prev=readQuote(storage,ids);assert.deepEqual(prev,quote(s));assert.deepEqual(Object.keys(prev[0]),['id','price']);assert.equal(readQuote(storage,['other']),null);
 const fresh=checkoutSummary(ids,{...data,products:data.products.map(p=>p.slug===ids[0]?{...p,price:p.price+100}:p)});assert.deepEqual(priceChanges(prev,fresh),[{id:ids[0],price:8950100,before:8950000}]);assert.deepEqual(priceChanges(quote(fresh),fresh),[]);
 raw='[{"id":"honey-ring","price":0}]';assert.equal(readQuote(storage,['honey-ring']),null);
});
test('checkout: four branches, pickup transfer counts without fake logistics',()=>{
 assert.equal(data.branches.length,4);const items=checkoutSummary(ids,data).items;assert.deepEqual(pickupPlan(items,'demo-1'),{here:1,elsewhere:1,unavailable:0});assert.deepEqual(pickupPlan(items,'demo-4'),{here:0,elsewhere:2,unavailable:0});assert.ok(data.branches.every(b=>!b.address&&!b.hours));
});
test('checkout: validate active receiving method and explicit consent',()=>{
 assert.deepEqual(validateCheckout(valid,data.branches),{});assert.ok(validateCheckout({...valid,phone:'123',email:'bad',branch:'fake',consent:false},data.branches).phone);assert.ok(validateCheckout({...valid,consent:false},data.branches).consent);assert.ok(validateCheckout({...valid,branch:'fake'},data.branches).branch);
 const delivery={...valid,method:'delivery',region:'Тестовый регион',city:'Тестовый город',postal:'000000',street:'Тестовая',house:'1',branch:''};assert.deepEqual(validateCheckout(delivery,data.branches),{});assert.ok(validateCheckout({...delivery,postal:'123'},data.branches).postal);assert.ok(validateCheckout({...delivery,city:'   '},data.branches).city);assert.equal(validateCheckout({...valid,postal:'bad'},data.branches).postal,undefined);
});
test('checkout: payment previews are clearly demonstrative',()=>{assert.deepEqual(Object.keys(paymentStates),['pending','success','error','cancel']);for(const state of Object.values(paymentStates))assert.match(state[1],/Демонстрация/);});
