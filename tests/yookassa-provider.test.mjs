import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {yookassaConfig,requireYooKassaQa} from '../config/payment.js';
import {commercePolicy} from '../config/commerce.js';
import {formatKopecks,parseKopecks,methodAmountAllowed,yookassaRequest,canonicalRequest,normalizeYooKassaResponse,createYooKassaProvider,safeConfirmationUrl} from '../services/payments/yookassa-provider.js';
import {createYooKassaTransport} from '../services/payments/yookassa-transport.js';
import {yookassaObservation,retryDecision,RETRY_WINDOW_MS,SUBMISSION_LEASE_MS} from '../services/payments/yookassa-policy.js';
import {MAX_KOPECKS} from '../services/order-logistics-policy.js';
const env={YOOKASSA_SHOP_ID:'100500',YOOKASSA_SECRET_KEY:'mock-yookassa-09.2',YOOKASSA_CAPTURE_MODE:'single',APP_URL:'https://localhost:3000'};
const config=yookassaConfig(env);
function fixture(method='CARD_ONLINE'){
 const p={id:randomUUID(),orderId:randomUUID(),idempotencyKey:randomUUID(),provider:'YOOKASSA',providerPaymentId:null,shopId:config.shopId,providerTest:true,confirmationUrl:null,method,currency:'RUB',amountKopecks:1250050n};
 p.providerRequest=yookassaRequest(p,config);return p;
}
function raw(p,status='pending',id=randomUUID()){
 return {id,status,paid:['succeeded','waiting_for_capture'].includes(status),test:true,amount:p.providerRequest.amount,recipient:{account_id:p.shopId},metadata:p.providerRequest.metadata,payment_method:{type:p.providerRequest.payment_method_data.type},...(status==='pending'&&{confirmation:{type:'redirect',confirmation_url:'https://yoomoney.ru/checkout/example?opaque=1'}})};
}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
test('09.2 exact BigInt conversion and published method limits',()=>{
 for(const v of [1n,99n,100n,199999n,1250050n,MAX_KOPECKS])assert.equal(parseKopecks(formatKopecks(v)),v);
 for(const v of ['1','01.00','1.1','1.001','-1.00','1e2','0.00','92233720368547758.08',1.25,null])assert.throws(()=>parseKopecks(v));
 for(const v of [0n,-1n,MAX_KOPECKS+1n,100])assert.throws(()=>formatKopecks(v));
 assert.equal(methodAmountAllowed('CARD_ONLINE',35000000n),true);assert.equal(methodAmountAllowed('CARD_ONLINE',35000001n),false);
 assert.equal(methodAmountAllowed('SBP',70000000n),true);assert.equal(methodAmountAllowed('SBP',70000001n),false);
 assert.equal(methodAmountAllowed('SBP',99n),false);assert.equal(methodAmountAllowed('CASH',100n),false);
});
test('09.2 config validates credentials, HTTPS origin, mode, timeout; runtime still disabled',()=>{
 for(const diff of [{YOOKASSA_SHOP_ID:'x'},{YOOKASSA_SECRET_KEY:'short'},{YOOKASSA_CAPTURE_MODE:'dual'},{APP_URL:'http://localhost:3000'},{APP_URL:'https://user:pass@localhost'},{APP_URL:'https://localhost/evil'},{YOOKASSA_REQUEST_TIMEOUT_MS:'36000'}]){
  assert.throws(()=>yookassaConfig({...env,...diff}),e=>!e.message.includes('mock-yookassa')&&!e.message.includes('user:pass'));
 }
 assert.throws(()=>commercePolicy({PAYMENT_MODE:'yookassa'}));
 assert.throws(()=>requireYooKassaQa({...env,NODE_ENV:'production'}));
 assert.throws(()=>createYooKassaTransport(config));
});
test('09.2 request uses canonical snapshot, fixed API, stable key, Basic Auth and GET identity',async()=>{
 const p=fixture(),response=raw(p),calls=[];
 const fetchMock=async(url,options)=>{calls.push({url,options});return json(response);};
 const provider=createYooKassaProvider(config,createYooKassaTransport(config,fetchMock));
 const a=await provider.submit(p),b=await provider.submit(p);
 assert.deepEqual(a,b);assert.equal(calls.length,2);
 for(const {url,options} of calls){
  assert.equal(url,'https://api.yookassa.ru/v3/payments');assert.equal(options.method,'POST');
  assert.equal(options.headers.Authorization,'Basic '+Buffer.from(config.shopId+':'+config.secretKey).toString('base64'));
  assert.equal(options.headers['Idempotence-Key'],p.idempotencyKey);assert.equal(options.redirect,'error');assert.equal(options.body,canonicalRequest(p.providerRequest));
  assert.equal(options.signal.aborted,false);
 }
 assert.equal(p.providerRequest.confirmation.return_url,'https://localhost:3000/payment/return?payment='+p.id);
 assert.deepEqual(p.providerRequest.metadata,{payment_id:p.id,order_id:p.orderId});
 assert.equal(p.providerRequest.capture,true);
 assert.equal(fixture('SBP').providerRequest.payment_method_data.type,'sbp');
 await provider.get({...p,providerPaymentId:response.id});assert.equal(calls[2].url,'https://api.yookassa.ru/v3/payments/'+response.id);assert.equal(calls[2].options.method,'GET');assert.equal(calls[2].options.headers['Idempotence-Key'],undefined);
 await assert.rejects(provider.get({...p,providerPaymentId:'../refunds'}));assert.equal(calls.length,3);
 await assert.rejects(provider.submit({...p,amountKopecks:p.amountKopecks+1n}));assert.equal(calls.length,3);
 const provider2=createYooKassaProvider({...config,origin:'https://localhost:3001'},createYooKassaTransport(config,fetchMock));
 await provider2.submit(p);assert.equal(calls[3].options.body,calls[0].options.body);
});
test('09.2 response binding checks amount, currency, shop, both local IDs, test and payment method',()=>{
 const p=fixture(),r=raw(p);
 for(const [status,expected] of [['pending','PENDING'],['succeeded','SUCCEEDED'],['canceled','CANCELLED'],['waiting_for_capture','UNKNOWN']]){
  const n=normalizeYooKassaResponse(raw(p,status,r.id)),{event,changes}=yookassaObservation(p,n,randomUUID());
  assert.equal(event.status,expected);assert.equal(event.reason,'PROVIDER_RESULT');assert.equal(changes.providerPaymentId,r.id);
  if(status==='pending'){assert.ok(changes.confirmationUrl);assert.match(event.confirmationUrlHash,/^[a-f0-9]{64}$/);}
 }
 for(const diff of [{amount:{value:'12500.51',currency:'RUB'}},{amount:{...r.amount,currency:'USD'}},{recipient:{account_id:'100501'}},{metadata:{...r.metadata,payment_id:randomUUID()}},{metadata:{...r.metadata,order_id:randomUUID()}},{test:false},{payment_method:{type:'sbp'}}]){
  const {event,changes}=yookassaObservation(p,normalizeYooKassaResponse({...r,...diff}),randomUUID());assert.equal(event.reason,'MISMATCH');assert.equal(event.status,'UNKNOWN');assert.deepEqual(changes,{});
 }
 const mismatch=yookassaObservation({...p,providerPaymentId:randomUUID()},normalizeYooKassaResponse(r),randomUUID());assert.equal(mismatch.event.reason,'MISMATCH');
 for(const diff of [{id:'bad'},{status:'other'},{paid:true},{test:undefined},{metadata:null},{amount:{value:'1.0',currency:'RUB'}},{confirmation:{type:'redirect',confirmation_url:'https://evil.example/checkout'}}])assert.throws(()=>normalizeYooKassaResponse({...r,...diff}));
 for(const url of ['http://yoomoney.ru/','https://yoomoney.ru.evil.test/','https://x@yoomoney.ru/','https://yoomoney.ru:444/','https://yoomoney.ru\\@evil.test'])assert.equal(safeConfirmationUrl(url),null);
});
test('09.2 errors are sanitized, bounded and never treated as cancellation',async()=>{
 const p=fixture(),requests=[];
 for(const [status,expected] of [[400,'REQUEST_REJECTED'],[401,'AUTH_ERROR'],[403,'AUTH_ERROR'],[404,'NOT_FOUND'],[429,'RATE_LIMIT'],[500,'PROVIDER_ERROR'],[302,'INVALID_RESPONSE']]){
  const t=createYooKassaTransport(config,async(...args)=>{requests.push(args);return json({description:'secret response'},status);});
  await assert.rejects(createYooKassaProvider(config,t).submit(p),e=>e.providerCode===expected&&!e.message.includes('secret response'));
 }
 const malformed=createYooKassaTransport(config,async()=>new Response('invalid',{headers:{'content-type':'application/json'}}));
 await assert.rejects(malformed.submit('{}',p.idempotencyKey),e=>e.providerCode==='INVALID_RESPONSE');
 const oversized=createYooKassaTransport(config,async()=>json({padding:'a'.repeat(140000)}));
 await assert.rejects(oversized.submit('{}',p.idempotencyKey),e=>e.providerCode==='INVALID_RESPONSE');
 const lost=createYooKassaTransport(config,async()=>{throw new Error('private data');});
 await assert.rejects(lost.submit('{}',p.idempotencyKey),e=>e.providerCode==='NETWORK_ERROR'&&!e.message.includes('private data'));
 const timeout=createYooKassaTransport({...config,timeoutMs:10},async(_url,{signal})=>new Promise((_,reject)=>{const keepAlive=setTimeout(()=>reject(new Error('late')),50);signal.addEventListener('abort',()=>{clearTimeout(keepAlive);reject(signal.reason);},{once:true});}));
 await assert.rejects(timeout.submit('{}',p.idempotencyKey),e=>e.providerCode==='TIMEOUT');
 const {event}=yookassaObservation(p,null,randomUUID(),{providerCode:'PROVIDER_ERROR'});assert.deepEqual(event,{status:'UNKNOWN',source:'TRANSPORT',reason:'PROVIDER_ERROR'});
});
test('09.2 retry window, backoff, in-flight lease, reserve expiry and retry count',()=>{
 const first=Date.now()-100000,last=first+1000,base={time:first+10000,first,last,lastCompleted:true,retryCount:0,reserveUntil:first+RETRY_WINDOW_MS+1000,quoteExpiresAt:null,hasIssue:false};
 assert.equal(retryDecision(base),'retry');
 assert.equal(retryDecision({...base,time:last+10}),'busy');
 assert.equal(retryDecision({...base,lastCompleted:false}),'busy');
 assert.equal(retryDecision({...base,lastCompleted:false,time:last+SUBMISSION_LEASE_MS}),'retry');
 for(const diff of [{first:null},{time:first+RETRY_WINDOW_MS},{retryCount:2},{reserveUntil:base.time},{quoteExpiresAt:base.time},{hasIssue:true}])assert.equal(retryDecision({...base,...diff}),'blocked');
});
