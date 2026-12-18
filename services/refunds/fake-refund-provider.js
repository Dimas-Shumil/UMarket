// Stateless deterministic QA provider: the same key always identifies the same refund.
export function fakeRefundObservation(refund,payment,status='SUCCEEDED'){
 if(payment.provider!=='FAKE'||!['SUCCEEDED','CANCELLED','PENDING'].includes(status))throw new Error('Invalid fake refund');
 return {id:'fake-refund:'+refund.id,paymentId:payment.providerPaymentId,shopId:payment.shopId,status,currency:'RUB',amountKopecks:String(refund.amountKopecks)};
}
