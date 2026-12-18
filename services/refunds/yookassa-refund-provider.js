import {yookassaId,providerError,createYooKassaRefundTransport} from '../payments/yookassa-transport.js';
import {canonicalRequest,parseKopecks} from '../payments/yookassa-provider.js';
import {providerRequest} from './refund-policy.js';
const statuses={pending:'PENDING',succeeded:'SUCCEEDED',canceled:'CANCELLED'};
export function normalizeRefundResponse(raw,payment,refund,expectedId=null){
 if(!raw||!yookassaId(raw.id)||expectedId&&raw.id!==expectedId||raw.payment_id!==payment.providerPaymentId||!Object.hasOwn(statuses,raw.status)||raw.amount?.currency!=='RUB'||parseKopecks(raw.amount.value)!==refund.amountKopecks)throw providerError('IDENTITY_CONFLICT');
 return {id:raw.id,paymentId:raw.payment_id,shopId:payment.shopId,status:statuses[raw.status],currency:'RUB',amountKopecks:String(refund.amountKopecks)};
}
// The app never constructs this adapter. QA callers explicitly inject a mock
// fetch implementation. No default/global fetch or production configuration.
export function createYooKassaRefundProvider(config,fetchImpl){
 if(config.test!==true||config.secretKey!=='mock-yookassa-09.6'||typeof fetchImpl!=='function'||fetchImpl===globalThis.fetch)throw new Error('Требуется имитация HTTP ЮKassa без реальных реквизитов.');
 const transport=createYooKassaRefundTransport(config,fetchImpl);
 function check(r,p){
  if(config.test!==true||p.provider!=='YOOKASSA'||p.providerTest!==true||p.shopId!==config.shopId||!yookassaId(p.providerPaymentId)||!yookassaId(r.id)||canonicalRequest(r.providerRequest)!==canonicalRequest(providerRequest(p,r.amountKopecks)))throw providerError('IDENTITY_CONFLICT');
 }
 return Object.freeze({
  async submit(r,p,signal){check(r,p);return normalizeRefundResponse(await transport.submit(canonicalRequest(r.providerRequest),r.id,signal),p,r);},
  async get(r,p,id,signal){check(r,p);return normalizeRefundResponse(await transport.get(id,signal),p,r,id);},
  async list(r,p,cursor,signal){check(r,p);const raw=await transport.listRefunds(p.providerPaymentId,cursor,signal);if(raw?.type!=='list'||!Array.isArray(raw.items)||raw.items.length>10||raw.next_cursor!=null&&(typeof raw.next_cursor!=='string'||!raw.next_cursor||raw.next_cursor.length>512))throw providerError('INVALID_RESPONSE');return {items:raw.items.map(x=>({id:x.id,paymentId:x.payment_id,status:x.status,amount:x.amount})),nextCursor:raw.next_cursor??null};}
 });
}
