import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {paymentSyncConfig} from '../config/payment-sync.js';
import {failureResult,discoverExternal} from '../services/payments/payment-reconciliation.service.js';
import {createYooKassaTransport,providerError} from '../services/payments/yookassa-transport.js';
import {createYooKassaProvider} from '../services/payments/yookassa-provider.js';
const cfg=paymentSyncConfig({});
test('09.3 runtime defaults disabled and invalid settings fail closed',()=>{
 assert.equal(cfg.enabled,false);assert.equal(cfg.webhook,false);assert.equal(cfg.concurrency,2);
 for(const env of [{PAYMENT_SYNC_ENABLED:'true'},{PAYMENT_SYNC_CONCURRENCY:'11'},{PAYMENT_SYNC_LEASE_MS:'1'},{PAYMENT_SYNC_BACKOFF_BASE_MS:'10000',PAYMENT_SYNC_BACKOFF_MAX_MS:'1000'}])assert.throws(()=>paymentSyncConfig(env));
});
test('09.3 backoff, Retry-After, retry exhaustion and authorization failure',()=>{
 const task={kind:'sync',job:{consecutiveFailures:0}};
 assert.equal(failureResult(task,cfg,providerError('NETWORK_ERROR'),()=>1).delay,5000);
 assert.equal(failureResult(task,cfg,Object.assign(providerError('RATE_LIMIT'),{retryAfterMs:90000}),()=>1).delay,90000);
 assert.equal(failureResult(task,cfg,providerError('AUTH_ERROR')).status,'MANUAL_REVIEW');
 assert.equal(failureResult({kind:'sync',job:{consecutiveFailures:7}},cfg,providerError('PROVIDER_ERROR')).status,'MANUAL_REVIEW');
});
test('09.3 discovery scans pages, rejects ambiguity/loop/incomplete scan, never assumes cancellation',async()=>{
 const p={id:randomUUID()},id=randomUUID(),signal=new AbortController().signal,first=new Date(),clock=new Date();
 const call=pages=>discoverExternal({list:async()=>pages.shift()},p,first,clock,{...cfg,maxPages:2},signal);
 const matching={id,metadata:{payment_id:p.id}};
 assert.deepEqual(await call([{items:[],nextCursor:'a'},{items:[matching],nextCursor:null}]),{id});
 assert.deepEqual(await call([{items:[],nextCursor:null}]),{id:null});
 assert.deepEqual(await call([{items:[matching,{...matching,id:randomUUID()}],nextCursor:null}]),{code:'AMBIGUOUS_EXTERNAL_ID'});
 assert.deepEqual(await call([{items:[matching],nextCursor:'a'},{items:[],nextCursor:'a'}]),{code:'PAGINATION_LOOP'});
 assert.deepEqual(await call([{items:[matching],nextCursor:'a'},{items:[],nextCursor:'b'}]),{code:'DISCOVERY_LIMIT'});
});
test('09.3 transport preserves sanitized retry delay, bounded list route, cancellation, strict GET ID',async()=>{
 const config={shopId:'100500',secretKey:'mock-yookassa-09.2',timeoutMs:1000};
 let calls=0;const transport=createYooKassaTransport(config,async(url,options)=>{
  calls++;assert.equal(options.method,'GET');assert.ok(url.startsWith('https://api.yookassa.ru/v3/payments?'));
  const params=new URL(url).searchParams;assert.equal(params.get('cursor'),'a&b');assert.equal(params.get('limit'),'10');
  return new Response('{}',{status:429,headers:{'retry-after':'90'}});
 });
 await assert.rejects(transport.list({from:new Date(0),to:new Date(),cursor:'a&b'}),e=>e.providerCode==='RATE_LIMIT'&&e.retryAfterMs===90000);
 const aborted=new AbortController();aborted.abort();
 await assert.rejects(transport.list({from:new Date(0),to:new Date(),cursor:'a&b',signal:aborted.signal}),e=>e.providerCode==='TIMEOUT');assert.equal(calls,1);
 const id=randomUUID(),value={id:randomUUID(),status:'succeeded',paid:true,test:true,amount:{value:'100.00',currency:'RUB'},metadata:{payment_id:randomUUID(),order_id:randomUUID()},recipient:{account_id:'100500'}};
 const provider=createYooKassaProvider(config,createYooKassaTransport(config,async()=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})));
 await assert.rejects(provider.read(id),e=>e.providerCode==='IDENTITY_CONFLICT');
});
