import { requireFakePayment, fakeScenarios, fakeIdentity } from '../../config/payment.js';
import { paymentProvider } from './provider.js';
import { MAX_KOPECKS } from '../order-logistics-policy.js';
// Provider contract: submit(snapshot), get(snapshot) -> normalized evidence.
// This adapter is deliberately deterministic, stateless and has no network access.
// Recovery can be tested after restarting the service without a second debit.
export function createFakeProvider(env = process.env) {
  requireFakePayment(env);
  function respond(payment, lookup) {
    if (payment.provider!==fakeIdentity.provider || payment.shopId!==fakeIdentity.shopId || !fakeScenarios.includes(payment.scenario) || payment.providerPaymentId!==`fake:${payment.id}`) throw new Error('Invalid fake payment');
    if (!lookup && payment.scenario==='lost_response') throw new Error('Simulated lost provider response');
    const status=payment.scenario==='decline'?'CANCELLED':payment.scenario==='unknown'?'UNKNOWN':payment.scenario==='delayed'&&!lookup?'PENDING':'SUCCEEDED';
    const amount=payment.scenario==='amount_mismatch'?(payment.amountKopecks===MAX_KOPECKS?payment.amountKopecks-1n:payment.amountKopecks+1n):payment.amountKopecks;
    return Object.freeze({eventId:`${payment.id}:${status}`,providerPaymentId:payment.providerPaymentId,shopId:payment.shopId,status,currency:payment.currency,amountKopecks:amount});
  }
  return paymentProvider({submit:async p=>respond(p,false),get:async p=>respond(p,true)});
}
