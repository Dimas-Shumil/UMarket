import {MAX_KOPECKS} from '../order-logistics-policy.js';
const check=(v,zero=false)=>{if(typeof v!=='bigint'||v<(zero?0n:1n)||v>MAX_KOPECKS)throw new Error('Invalid fiscal amount');return v;};
// Preserve identity, not the entire checkout snapshot (no recipient or documents).
export function fiscalItems(payment){
 if(payment.currency!=='RUB'||!Array.isArray(payment.items)||!payment.items.length)throw new Error('Invalid payment snapshot');
 const seen=new Set(),lines=payment.items.map(i=>{
  if(seen.has(i.id)||i.paymentId!==payment.id||typeof i.snapshot?.name!=='string'||!i.snapshot.name.trim())throw new Error('Invalid payment item');
  seen.add(i.id);
  return {paymentItemId:i.id,lineKey:'item:'+i.id,kind:'ITEM',amountKopecks:check(i.amountKopecks),snapshot:{name:i.snapshot.name,sku:i.snapshot.sku??null,uin:i.snapshot.uin??null,condition:i.snapshot.condition??null,itemId:i.itemId,branchId:i.branchId}};
 }).sort((a,b)=>a.lineKey.localeCompare(b.lineKey));
 if(lines.reduce((s,i)=>s+i.amountKopecks,0n)!==check(payment.itemsKopecks))throw new Error('Item total mismatch');
 const delivery=check(payment.deliveryKopecks,true);
 if(delivery)lines.push({paymentItemId:null,lineKey:'delivery',kind:'DELIVERY',amountKopecks:delivery,snapshot:{name:'Доставка'}});
 if(lines.reduce((s,i)=>s+i.amountKopecks,0n)!==check(payment.amountKopecks))throw new Error('Payment total mismatch');
 return lines;
}
// Pure allocation for later fulfillment: every line can be consumed only once.
export function settlementItems(lines,keys,alreadySettled=[]){
 if(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length||keys.some(k=>alreadySettled.includes(k)))throw new Error('Invalid settlement allocation');
 const selected=keys.map(k=>{const line=lines.find(i=>i.lineKey===k);if(!line)throw new Error('Unknown fiscal line');return line;});
 return {lines:selected,amountKopecks:selected.reduce((s,l)=>s+check(l.amountKopecks),0n)};
}
