import { requireCommerce, demoStock } from './commerce.service.js';
import { publicStock, publishedProduct, project, publicImagePath } from './catalog.service.js';
import { lockedSession, owner } from './shopping.service.js';
import { reject, consentCode } from './auth.service.js';
import { lockedSettings } from './trade-settings.service.js';
import { now, lockItem } from './reservation.service.js';
import { confirmationDeadline, jsonSafe, ownerKey, QUOTE_MS, MAX_ITEMS, signQuote } from './order-policy.js';
export const orderConflict=(message,details={})=>{throw Object.assign(new Error(message),{status:409,orderConflict:true,details});};
export const catalogLock=tx=>tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('umarket:first-owner',601))`;
export async function buyerOwner(tx,session){if(!session?.id)reject(401);const fresh=await lockedSession(tx,session.id);return owner(tx,fresh,true);}
export async function consentVersion(tx,lock=false){
  if(lock)await tx.$queryRaw`SELECT v.id FROM "LegalVersion" v JOIN "LegalDocument" d ON d.id=v."documentId" WHERE d.code=${consentCode} AND v.status='PUBLISHED' FOR SHARE OF v,d`;
  const version=await tx.legalVersion.findFirst({where:{status:'PUBLISHED',document:{code:consentCode}},orderBy:{revision:'desc'},select:{id:true,revision:true,content:true}});
  if(!version)reject(503);return version;
}
const media={where:{kind:'photo',asset:{state:'READY',access:'PUBLIC'}},orderBy:[{position:'asc'},{id:'asc'}],include:{asset:true}};
export async function loadCheckout(tx,identity,input,{lock=false}={}){
  if(!Array.isArray(input.lineIds)||input.lineIds.length<1||input.lineIds.length>MAX_ITEMS||new Set(input.lineIds).size!==input.lineIds.length)reject(400);
  const list=await tx.shoppingList.findUnique({where:identity,select:{id:true,mergedAt:true}});
  if(!list||list.mergedAt)orderConflict('Корзина изменилась.');
  const lines=await tx.cartLine.findMany({where:{listId:list.id},select:{id:true,itemId:true},orderBy:{itemId:'asc'}});
  const ids=[...input.lineIds].sort();
  if(lines.length!==ids.length||lines.map(l=>l.id).sort().some((id,i)=>id!==ids[i]))orderConflict('Состав корзины изменился.');
  if(lock)for(const l of lines)await lockItem(tx,l.itemId);
  const pickup=input.fulfillmentMethod==='PICKUP'?await tx.branch.findFirst({where:{publicSlug:input.pickupBranch,active:true,services:{some:{code:'PICKUP'}}},select:{id:true,version:true,name:true,publicSlug:true}}):null;
  if(input.fulfillmentMethod==='PICKUP'&&!pickup)orderConflict('Выбранный филиал недоступен.');
  const rows=[];
  for(const line of lines){
    const item=await tx.item.findFirst({where:{id:line.itemId,...publicStock,priceKopecks:{gt:0},product:publishedProduct},include:{branch:{include:{hours:true}},stones:{orderBy:{id:'asc'}},media,product:{include:{category:true,collections:{where:{collection:{status:'PUBLISHED'}},include:{collection:true}},media}}}});
    if(!item||demoStock(item)||!project(item.product,item))orderConflict('Изделие больше недоступно.',{lineId:line.id});
    const snapshot=jsonSafe({name:item.product.name,categorySlug:item.product.category.slug,category:item.product.category.name,description:item.product.description,manufacturer:item.product.manufacturer,sku:item.sku,uin:item.uin,manufacturerSku:item.manufacturerSku,metal:item.metal,color:item.color,fineness:item.fineness,weightGrams:item.weightGrams,sizeValue:item.sizeValue,sizeUnit:item.sizeUnit,condition:item.condition,conditionDescription:item.conditionDescription,defects:item.defects,completeness:item.completeness,stones:item.stones.map(({id,itemId,...s})=>s),branchName:item.branch.name,branchAddress:item.branch.address,productId:item.productId,itemId:item.id});
    const assets=[...new Map([...item.media,...(item.condition==='NEW'?item.product.media:[])].filter(m=>publicImagePath(m.asset)).map(m=>[m.asset.id,m.asset])).values()];
    snapshot.photoRefs=assets.map(a=>({assetId:a.id,checksum:a.checksum}));
    rows.push({line,item,snapshot,assets});
  }
  const settings=lock?await lockedSettings(tx,'reservations'):await tx.reservationSettings.findUniqueOrThrow({where:{id:1}});
  const time=await now(tx), branches=[...new Map(rows.map(r=>[r.item.branch.id,r.item.branch])).values()];
  const due=confirmationDeadline(time,branches,settings.confirmationMinutes,settings.maxPendingHours);
  if(!due)orderConflict('Нет доступного графика подтверждения в ближайшие 72 часа.');
  const total=rows.reduce((sum,r)=>sum+r.item.priceKopecks,0n);
  if(total>9223372036854775807n)orderConflict('Сумма заказа превышает допустимую.');
  const version=await consentVersion(tx,lock);
  return {rows,pickup,settings,time,due,total,version};
}
export function quoteClaims(security,identity,input,data){
  return {owner:ownerKey(security,identity),fulfillmentMethod:input.fulfillmentMethod,deliveryMode:input.deliveryMode??null,pickupBranch:input.pickupBranch??null,pickupId:data.pickup?.id??null,pickupVersion:data.pickup?.version??null,settingsVersion:data.settings.version,consentVersionId:data.version.id,
    lines:data.rows.map(({line,item,snapshot,assets})=>({id:line.id,itemId:item.id,version:item.version,price:item.priceKopecks.toString(),branchId:item.branchId,branchVersion:item.branch.version,productVersion:item.product.version,details:security.digest('order-item-snapshot-v1',JSON.stringify([snapshot,assets.map(a=>[a.id,a.checksum])]))})),total:data.total.toString()};
}
export async function checkoutQuote(db,session,input,security,env=process.env){requireCommerce('orders',env);return db.$transaction(async tx=>{
  // Use same order of locks as creation; the calculation never creates a hold.
  await catalogLock(tx);const identity=await buyerOwner(tx,session),data=await loadCheckout(tx,identity,input);
  const claims=quoteClaims(security,identity,input,data);
  return {quote:signQuote(security,{...claims,expiresAt:+data.time+QUOTE_MS}),items:data.rows.map(({line,item})=>({lineId:line.id,name:item.product.name,priceKopecks:item.priceKopecks.toString(),branch:item.branch.name})),itemsTotalKopecks:data.total.toString(),deliveryKopecks:data.pickup?'0':null,totalKopecks:data.pickup?data.total.toString():null,confirmationDueAt:data.due.toISOString(),consentVersionId:data.version.id,requiresTransfer:!!data.pickup&&data.rows.some(r=>r.item.branchId!==data.pickup.id)};
},{timeout:20000,maxWait:10000});}
