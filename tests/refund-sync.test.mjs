import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {providerRequest} from '../services/refunds/refund-policy.js';
import {createYooKassaRefundProvider,normalizeRefundResponse} from '../services/refunds/yookassa-refund-provider.js';
const p={provider:'YOOKASSA',providerTest:true,shopId:'1234',providerPaymentId:randomUUID()},r={id:randomUUID(),amountKopecks:123n};r.providerRequest=providerRequest(p,r.amountKopecks);
const id=randomUUID(),raw={id,payment_id:p.providerPaymentId,amount:{value:'1.23',currency:'RUB'},status:'succeeded'};
const config={test:true,shopId:p.shopId,secretKey:'mock-yookassa-09.6',timeoutMs:1000};
test('YooKassa mock transport uses refund endpoints and stable idempotence',async()=>{
 const calls=[],adapter=createYooKassaRefundProvider(config,async(url,opts)=>{calls.push({url,opts});return Response.json(url.includes('?')?{type:'list',items:[raw]}:raw);});
 assert.equal((await adapter.submit(r,p)).status,'SUCCEEDED');await adapter.get(r,p,id);await adapter.list(r,p);
 assert.equal(calls[0].url,'https://api.yookassa.ru/v3/refunds');assert.equal(calls[0].opts.headers['Idempotence-Key'],r.id);
 assert.deepEqual(JSON.parse(calls[0].opts.body),r.providerRequest);
 assert.equal(calls[1].url,'https://api.yookassa.ru/v3/refunds/'+id);assert.match(calls[2].url,/payment_id=/);
});
test('mismatched provider identity, amount or status is rejected',()=>{
 for(const o of [{...raw,payment_id:randomUUID()},{...raw,amount:{value:'1.24',currency:'RUB'}},{...raw,status:'created'},{...raw,id:'bad'}])assert.throws(()=>normalizeRefundResponse(o,p,r));
 assert.throws(()=>normalizeRefundResponse(raw,p,r,randomUUID()));
});
test('network loss never normalizes to cancellation; real payments cannot submit',async()=>{
 let calls=0;const adapter=createYooKassaRefundProvider(config,async()=>{calls++;throw Error('lost');});
 await assert.rejects(adapter.submit(r,p),e=>e.providerCode==='NETWORK_ERROR');
 await assert.rejects(adapter.submit(r,{...p,providerTest:false}));assert.equal(calls,1);
});

test('adapter rejects global fetch and non-mock credentials',()=>{assert.throws(()=>createYooKassaRefundProvider(config,globalThis.fetch));assert.throws(()=>createYooKassaRefundProvider({...config,secretKey:'live_key'},()=>{}));});
