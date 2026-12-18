import { createHash } from 'node:crypto';
import { MAX_KOPECKS } from '../order-logistics-policy.js';
import { paymentProvider } from './provider.js';
import { yookassaId, providerError } from './yookassa-transport.js';

const methodMap=Object.freeze({CARD_ONLINE:'bank_card',SBP:'sbp'});
// Published per-payment limits. Merchant-specific and monthly limits remain
// provider-side checks; never split an order to bypass a limit.
const maxByMethod=Object.freeze({CARD_ONLINE:35000000n,SBP:70000000n});
export const methodAmountAllowed=(method,amount)=>Object.hasOwn(maxByMethod,method)&&typeof amount==='bigint'&&amount>=100n&&amount<=maxByMethod[method];
const providerStatusMap=Object.freeze({pending:'PENDING',succeeded:'SUCCEEDED',canceled:'CANCELLED',waiting_for_capture:'UNKNOWN'});
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const canonicalRequest=v=>JSON.stringify(canonical(v));

export function formatKopecks(value) {
  if(typeof value!=='bigint'||value<=0n||value>MAX_KOPECKS)throw new RangeError('Invalid payment amount');
  return (value/100n).toString()+'.'+(value%100n).toString().padStart(2,'0');
}
export function parseKopecks(value) {
  if(typeof value!=='string'||! /^(?:0|[1-9]\d{0,16})\.\d{2}$/.test(value))throw providerError('INVALID_RESPONSE');
  const number=BigInt(value.replace('.',''));
  if(number<=0n||number>MAX_KOPECKS)throw providerError('INVALID_RESPONSE');
  return number;
}
export function returnUrl(origin,id) {
  if(!yookassaId(id))throw new TypeError('Invalid local payment ID');
  const url=new URL('/payment/return',origin);
  if(url.protocol!=='https:'||url.username||url.password)throw new TypeError('Invalid return origin');
  url.searchParams.set('payment',id);
  return url.href;
}
export function yookassaRequest(payment,config) {
  if(!yookassaId(payment.id)||!yookassaId(payment.orderId)||!methodAmountAllowed(payment.method,payment.amountKopecks)||payment.currency!=='RUB'||config.capture!==true)throw new TypeError('Invalid payment snapshot');
  return {
    amount:{value:formatKopecks(payment.amountKopecks),currency:'RUB'},
    capture:true,
    confirmation:{type:'redirect',return_url:returnUrl(config.origin,payment.id)},
    payment_method_data:{type:methodMap[payment.method]},
    description:'Оплата заказа UMarket',
    metadata:{payment_id:payment.id,order_id:payment.orderId}
  };
}
// Only known YooKassa checkout hosts are accepted in 09.2. Other partner hosts
// must be confirmed before being added; no arbitrary redirect from a client.
export function safeConfirmationUrl(value) {
  if(typeof value!=='string'||value.length>2048||/[\s\\]/.test(value))return null;
  try {
    const u=new URL(value);
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
      ['yookassa.ru','yoomoney.ru','checkout.yookassa.ru','checkout.yoomoney.ru'].includes(u.hostname)?u.href:null;
  } catch { return null; }
}
export function normalizeYooKassaResponse(raw) {
  if(!object(raw)||!yookassaId(raw.id)||!Object.hasOwn(providerStatusMap,raw.status)||
      !object(raw.recipient)||typeof raw.recipient.account_id!=='string'||!/^\d{1,32}$/.test(raw.recipient.account_id)||
      !object(raw.amount)||typeof raw.amount.currency!=='string'||! /^[A-Z]{3}$/.test(raw.amount.currency)||
      !object(raw.metadata)||!yookassaId(raw.metadata.payment_id)||!yookassaId(raw.metadata.order_id)||
      typeof raw.test!=='boolean'||typeof raw.paid!=='boolean')throw providerError('INVALID_RESPONSE');
  if(raw.paid!==(raw.status==='succeeded'||raw.status==='waiting_for_capture'))throw providerError('INVALID_RESPONSE');
  let observedMethod=null,confirmationUrl=null;
  if(raw.payment_method!==undefined&&raw.payment_method!==null) {
    if(!object(raw.payment_method)||typeof raw.payment_method.type!=='string'||! /^[a-z0-9_]{1,32}$/.test(raw.payment_method.type))throw providerError('INVALID_RESPONSE');
    observedMethod=raw.payment_method.type;
  }
  if(raw.status==='pending'&&raw.confirmation!=null) {
    if(!object(raw.confirmation)||raw.confirmation.type!=='redirect'||!(confirmationUrl=safeConfirmationUrl(raw.confirmation.confirmation_url)))throw providerError('INVALID_RESPONSE');
  }
  const normalized={providerPaymentId:raw.id,shopId:raw.recipient.account_id,status:providerStatusMap[raw.status],
    currency:raw.amount.currency,amountKopecks:parseKopecks(raw.amount.value),localPaymentId:raw.metadata.payment_id,
    orderId:raw.metadata.order_id,providerStatus:raw.status,test:raw.test,paid:raw.paid,method:observedMethod,confirmationUrl};
  // This is a digest of normalized evidence, not a notification ID from YooKassa.
  return Object.freeze({...normalized,eventId:hash(canonicalRequest({...normalized,amountKopecks:normalized.amountKopecks.toString(),confirmationUrl:confirmationUrl?hash(confirmationUrl):null}))});
}
export function createYooKassaProvider(config,transport) {
  function check(payment) {
    if(payment.provider!=='YOOKASSA'||payment.shopId!==config.shopId||payment.providerTest!==true||
       !yookassaId(payment.idempotencyKey)||!object(payment.providerRequest))throw new TypeError('Invalid YooKassa payment');
    // Keep retries identical even if APP_URL or other deployment settings change.
    const expected=yookassaRequest(payment,{...config,origin:new URL(payment.providerRequest.confirmation.return_url).origin});
    if(canonicalRequest(expected)!==canonicalRequest(payment.providerRequest))throw new TypeError('Invalid stored YooKassa request');
  }
  async function read(id,signal){if(!yookassaId(id))throw providerError('INVALID_RESPONSE');const observation=normalizeYooKassaResponse(await transport.get(id,signal));if(observation.providerPaymentId!==id)throw providerError('IDENTITY_CONFLICT');return observation;}
  return paymentProvider({
    async submit(payment,signal){check(payment);return normalizeYooKassaResponse(await transport.submit(canonicalRequest(payment.providerRequest),payment.idempotencyKey,signal));},
    async get(payment,signal){check(payment);return read(payment.providerPaymentId,signal);},
    read,
    async list(query){const raw=await transport.list(query);if(raw?.type!=='list'||!Array.isArray(raw.items)||raw.items.length>10||raw.next_cursor!=null&&(typeof raw.next_cursor!=='string'||!raw.next_cursor||raw.next_cursor.length>512))throw providerError('INVALID_RESPONSE');return {items:raw.items,nextCursor:raw.next_cursor??null};}
  });
}
