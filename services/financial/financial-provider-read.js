import {createFakeProvider} from '../payments/fake-provider.js';
import {compareProvider,compareBatch} from './financial-policy.js';
// For 09.7 only deterministic QA fake reads. YooKassa observations are supplied
// by isolated mock fixtures, never HTTP or browser request bodies.
export async function inspectFakePayment(p,env){
 if(p.provider!=='FAKE'||!p.providerPaymentId)return {complete:false,codes:['PROVIDER_IDENTITY_UNKNOWN']};
 const local={provider:p.provider,shopId:p.shopId,mode:'TEST',paymentId:p.id,externalId:p.providerPaymentId,status:p.status,currency:p.currency,amountKopecks:p.amountKopecks};
 try{
  const e=await createFakeProvider(env).get(p);
  const external={provider:'FAKE',shopId:e.shopId,mode:'TEST',paymentId:p.id,externalId:e.providerPaymentId,status:e.status,currency:e.currency,amountKopecks:e.amountKopecks};
  return {complete:true,codes:compareProvider(local,external)};
 }catch{return {complete:false,codes:['PROVIDER_UNAVAILABLE']};}
}
// Bounded offline inventory comparison. A complete final page is required to
// assert a missing operation; provider duplicates/pagination loops fail closed.
export async function inspectProviderPages(local,readPage,{maxPages=20}={}){
 const external=[],seen=new Set();let cursor=null;
 try{
  for(let n=0;n<maxPages;n++){
   const page=await readPage(cursor);
   if(!page||!Array.isArray(page.items)||page.items.length>100)throw Error('invalid page');
   external.push(...page.items);
   if(page.nextCursor==null)return compareBatch(local,external,{complete:true});
   if(typeof page.nextCursor!=='string'||!page.nextCursor||seen.has(page.nextCursor))break;
   seen.add(page.nextCursor);cursor=page.nextCursor;
  }
 }catch{return {...compareBatch(local,external),error:'PROVIDER_UNAVAILABLE'};}
 return {...compareBatch(local,external),error:'PROVIDER_INCOMPLETE'};
}
