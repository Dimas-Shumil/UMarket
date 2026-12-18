import {createHash} from 'node:crypto';
export const scenarios=Object.freeze(['success','lost_response','pending','rate_limit','server_error','invalid_response','reject','unknown']);
export const terminal=s=>['SUCCEEDED','FAILED'].includes(s);
export function canonical(value){
 if(typeof value==='bigint')return value.toString();
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
 return value;
}
export const fingerprint=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export function mockRequest(payment,lines){
 return canonical({test:true,configVersion:1,purpose:'MOCK_PAYMENT',scope:'ORDER',paymentId:payment.id,currency:payment.currency,amountKopecks:payment.amountKopecks,items:lines});
}
export function observation(op,response){
 if(!response||response.test!==true||response.operationId!==op.id||response.fingerprint!==op.fingerprint||response.amountKopecks!==op.amountKopecks.toString()||response.currency!==op.currency||!['SUCCEEDED','PENDING','FAILED'].includes(response.status))return {status:'UNKNOWN',reason:'INVALID_RESPONSE'};
 return {status:response.status,reason:'MOCK_RESULT'};
}
export function retryPolicy(job,op,cfg,now){
 return job.attempts>=cfg.maxAttempts||now.getTime()-op.createdAt.getTime()>=cfg.window?'MANUAL_REVIEW':'PENDING';
}
