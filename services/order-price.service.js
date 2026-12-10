import { calculateSale,discountLimit,saleBase } from './sales-policy.js';
import { currentPrice } from './order-admin-policy.js';
import { jsonSafe } from './order-policy.js';
export function pricePreview(row,actor,settings,input){
 if(input.lines.length!==row.items.length||new Set(input.lines.map(l=>l.lineId)).size!==row.items.length)return null;
 const lines=[];for(const line of row.items){const v=input.lines.find(l=>l.lineId===line.id);if(!v||!line.item.priceKopecks||line.item.priceKopecks<=0n)return null;
 const base=saleBase(line.item.priceKopecks,line.unitPriceKopecks),limit=discountLimit(actor.role,settings),calc=calculateSale(base,v.discountMode,v.discountValue,limit,v.reason);if(!calc)return null;
 lines.push({lineId:line.id,itemVersion:line.item.version,catalogPriceKopecks:line.item.priceKopecks,baseKopecks:base,previousPriceKopecks:currentPrice(line),newPriceKopecks:calc.total,discountKopecks:calc.discount,reason:calc.discount>0n?v.reason:null,discountLimitSnapshot:limit});}
 return jsonSafe({version:row.version,settingsVersion:settings.version,lines,totalKopecks:lines.reduce((n,l)=>n+l.newPriceKopecks,0n)});
}
