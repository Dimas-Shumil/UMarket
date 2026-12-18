import { createHash } from 'node:crypto';
import { errorCodes } from './yookassa-transport.js';

// The caller selects a verified, normalized provider result, never browser data.
const hash=value=>createHash('sha256').update(value).digest('hex');
export const failureObservation=error=>({status:'UNKNOWN',source:'TRANSPORT',reason:errorCodes.includes(error?.providerCode)?error.providerCode:'TRANSPORT_ERROR'});
export function yookassaObservation(payment,observation,operationId,error) {
  if(!observation)return {event:failureObservation(error),changes:{}};
  const o=observation;
  const matched=(payment.providerPaymentId===null||payment.providerPaymentId===o.providerPaymentId)&&o.shopId===payment.shopId&&
    o.amountKopecks===payment.amountKopecks&&o.currency===payment.currency&&o.localPaymentId===payment.id&&o.orderId===payment.orderId&&
    o.test===payment.providerTest&&(o.method===null||o.method===payment.providerRequest.payment_method_data.type);
  const event={status:matched?o.status:'UNKNOWN',source:'PROVIDER',reason:matched?'PROVIDER_RESULT':'MISMATCH',
    // API reads do not have a notification ID. Scope evidence to its ledger command.
    providerEventId:'yk:'+operationId+':'+o.eventId,observedProviderId:o.providerPaymentId,observedShopId:o.shopId,
    observedStatus:o.status,observedAmountKopecks:o.amountKopecks,observedCurrency:o.currency,
    observedLocalPaymentId:o.localPaymentId,observedOrderId:o.orderId,observedProviderStatus:o.providerStatus,
    observedTest:o.test,observedPaid:o.paid,observedMethod:o.method};
  const changes={};
  if(matched&&payment.providerPaymentId===null)changes.providerPaymentId=o.providerPaymentId;
  if(matched&&o.status==='PENDING'&&o.confirmationUrl&&payment.confirmationUrl===null){
    changes.confirmationUrl=o.confirmationUrl;event.confirmationUrlHash=hash(o.confirmationUrl);
  }
  return {event,changes};
}
export const RETRY_LIMIT=2, RETRY_WINDOW_MS=23*3600000, SUBMISSION_LEASE_MS=45000;
export function retryDecision({time,first,last,lastCompleted,retryCount,reserveUntil,quoteExpiresAt,hasIssue}) {
  if(!first||!last||retryCount>=RETRY_LIMIT||time-first>=RETRY_WINDOW_MS||time<first||
      reserveUntil<=time||(quoteExpiresAt&&quoteExpiresAt<=time)||hasIssue)return 'blocked';
  if(time<last||(!lastCompleted&&time-last<SUBMISSION_LEASE_MS)||time-last<1000*2**retryCount)return 'busy';
  return 'retry';
}
