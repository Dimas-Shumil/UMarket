import {createHash} from 'node:crypto';
export const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const bad=()=>{throw Object.assign(new Error('Некорректные данные возврата.'),{status:400});};
export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function kopecks(value){
 if(typeof value!=='string'||!/^[1-9][0-9]{0,18}$/.test(value)||BigInt(value)>9223372036854775807n)bad();
 return BigInt(value);
}
export function normalizeInput(x){
 if(!x||typeof x.operationId!=='string'||typeof x.paymentId!=='string'||!uuid.test(x.operationId)||!uuid.test(x.paymentId)||typeof x.reason!=='string'||x.reason!==x.reason.trim()||!x.reason||x.reason.length>300||/[\x00-\x1f\x7f]/.test(x.reason)||!Array.isArray(x.items)||!x.items.length||x.items.length>21||Object.keys(x).some(k=>!['operationId','paymentId','reason','items'].includes(k)))bad();
 const items=x.items.map(i=>{
  if(!i||Object.keys(i).some(k=>!['paymentItemId','amountKopecks'].includes(k))||!(i.paymentItemId===null||typeof i.paymentItemId==='string'&&uuid.test(i.paymentItemId)))bad();
  return {paymentItemId:i.paymentItemId,lineKey:i.paymentItemId??'DELIVERY',amountKopecks:kopecks(i.amountKopecks)};
 }).sort((a,b)=>a.lineKey.localeCompare(b.lineKey));
 if(new Set(items.map(i=>i.lineKey)).size!==items.length)bad();
 const amount=items.reduce((n,i)=>n+i.amountKopecks,0n);
 if(amount>9223372036854775807n)bad();
 return {...x,items,amountKopecks:amount,fingerprint:digest([x.paymentId,x.reason,items.map(i=>[i.lineKey,String(i.amountKopecks)])])};
}
export function providerRequest(p,amount){
 return {payment_id:p.providerPaymentId,amount:{currency:'RUB',value:String(amount/100n)+'.'+String(amount%100n).padStart(2,'0')}};
}
export const latest=r=>r.events?.[0]??null;
export const terminal=s=>['SUCCEEDED','CANCELLED'].includes(s);
export const refundReadSelect={orderBy:{createdAt:'asc'},select:{id:true,amountKopecks:true,createdAt:true,items:{select:{paymentItemId:true,lineKey:true,amountKopecks:true}},events:{orderBy:{version:'desc'},take:1,select:{status:true,version:true,providerRefundId:true}}}};
export function refundSummary(payment,{lines=false,allowedItems=null}={}){
 if(!payment)return null;
 const histories=(payment.refunds??[]).map(r=>({id:r.id,amountKopecks:allowedItems? r.items.filter(i=>allowedItems.has(i.paymentItemId)).reduce((n,i)=>n+i.amountKopecks,0n):r.amountKopecks,status:latest(r)?.status??'UNKNOWN',createdAt:r.createdAt})).filter(r=>r.amountKopecks>0n);
 const returned=histories.filter(r=>r.status==='SUCCEEDED').reduce((n,r)=>n+r.amountKopecks,0n);
 const pending=histories.filter(r=>!terminal(r.status)).reduce((n,r)=>n+r.amountKopecks,0n);
 const paid=allowedItems?payment.items.filter(i=>allowedItems.has(i.id)).reduce((n,i)=>n+i.amountKopecks,0n):payment.amountKopecks;
 return {paidKopecks:String(paid),returnedKopecks:String(returned),pendingKopecks:String(pending),availableKopecks:String(paid-returned-pending),history:histories.map(r=>({...r,amountKopecks:String(r.amountKopecks)})),...(lines&&{paymentId:payment.id,lines:[...payment.items.map(i=>({paymentItemId:i.id,orderItemId:i.orderItemId,amountKopecks:i.amountKopecks})),{paymentItemId:null,amountKopecks:payment.deliveryKopecks}].map(i=>({...i,amountKopecks:String(i.amountKopecks),availableKopecks:String(i.amountKopecks-(payment.refunds??[]).filter(r=>latest(r)?.status!=='CANCELLED').flatMap(r=>r.items).filter(x=>x.paymentItemId===i.paymentItemId).reduce((n,x)=>n+x.amountKopecks,0n))}))})};
}
