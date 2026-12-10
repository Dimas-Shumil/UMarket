import { transferSelection,noOpenTransfer } from './transfer-policy.js';
import { itemScope } from './item-policy.js';
import { reject } from './auth.service.js';
import { publicImagePath, publicStock } from './catalog.service.js';
import { dto, codeIssuer } from './reservation.service.js';
import { json } from './offline-sale.service.js';
const employee={id:true,firstName:true,lastName:true};
const media={where:{kind:'photo',asset:{state:'READY'}},orderBy:[{position:'asc'},{id:'asc'}],include:{asset:true}};
const itemInclude={product:{include:{media}},media,branch:true,stones:true,transfers:transferSelection};
const include={item:{include:itemInclude},branch:{select:{id:true,name:true}},createdBy:{select:employee}};
const salesInclude={branch:{select:{id:true,name:true}},employee:{select:employee}};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const searchItem=q=>({OR:[{sku:{contains:q,mode:'insensitive'}},{uin:{contains:q,mode:'insensitive'}},{product:{name:{contains:q,mode:'insensitive'}}}]});
export function tradeItem(item) {
  const asset=(item.media.length?item.media:item.condition==='NEW'?item.product.media:[])[0]?.asset;
  const photo=asset?.storageKind==='UPLOAD'?`/api/admin/items/${item.id}/trade-photo/${asset.id}/thumb.webp`:asset?publicImagePath({...asset,access:'PUBLIC'}):null;
  return json({id:item.id,transfer:item.transfers?.[0]??null,sku:item.sku,uin:item.uin,name:item.product.name,status:item.status,productStatus:item.product.status,branchId:item.branchId,branchName:item.branch?.name,branchActive:item.branch?.active,version:item.version,priceKopecks:item.priceKopecks,condition:item.condition,metal:item.metal,fineness:item.fineness,weightGrams:item.weightGrams,sizeValue:item.sizeValue,sizeUnit:item.sizeUnit,color:item.color,conditionDescription:item.conditionDescription,defects:item.defects,completeness:item.completeness,stones:item.stones.map(({kind,quantity,carats,cut,color,clarity})=>({kind,quantity,carats,cut,color,clarity})),photo});
}
const reservationView=(r, actor, time)=>({...dto(r),item:tradeItem(r.item),branch:r.branch,createdBy:r.createdBy,customerName:r.origin==='FITTING'&&actor.role!=='OWNER'?null:r.customerName,customerPhone:(actor.role==='STAFF'||(r.origin!=='EMPLOYEE'&&actor.role!=='OWNER'))&&r.customerPhone?'•••'+r.customerPhone.slice(-4):r.customerPhone,identified:!!r.codeDigest,overdue:r.status==='ACTIVE'&&!r.item.transfers?.length&&r.expiresAt<=time,blockedByPayment:r.status==='ACTIVE'&&!['NOT_STARTED','CONFIRMED_UNPAID'].includes(r.paymentState),serverNow:time.toISOString()});
export async function listReservations(db,actor,query) {
  const {q,branchId,purpose,status,page,limit}=query;
  return db.$transaction(async tx=>{
    const time=(await tx.$queryRaw`SELECT clock_timestamp()::timestamptz(3) AS now`)[0].now;
    const where={...itemScope(actor),...(branchId&&{branchId}),...(purpose&&{purpose}),...(status==='BLOCKED'?{status:'ACTIVE',expiresAt:{lte:time},paymentState:{notIn:['NOT_STARTED','CONFIRMED_UNPAID']}}:status?{status}:{}),...(q&&{OR:[{item:searchItem(q)},...(uuid.test(q)?[{id:q}]:[])]})};
    const [total,rows]=await Promise.all([tx.reservation.count({where}),tx.reservation.findMany({where,include,orderBy:[{createdAt:'desc'},{id:'desc'}],skip:(page-1)*limit,take:limit})]);
    return {total,page,limit,rows:rows.map(r=>reservationView(r,actor,time))};
  },{isolationLevel:'RepeatableRead'});
}
export async function reservationDetail(db,actor,id){const r=await db.reservation.findFirst({where:{id,...itemScope(actor)},include});if(!r)reject(404);const time=(await db.$queryRaw`SELECT clock_timestamp()::timestamptz(3) AS now`)[0].now;return {...reservationView(r,actor,time),canRecoverCode:r.origin==='EMPLOYEE'&&!!r.codeDigest&&r.status==='ACTIVE'&&r.expiresAt>time&&await codeIssuer(db,r)===actor.id};}
export async function reservationHistory(db,actor,id,{page,limit}){
  const r=await db.reservation.findFirst({where:{id,...itemScope(actor)},select:{id:true,itemId:true,branchId:true}});if(!r)reject(404);
  const where={objectType:'Item',objectId:r.itemId,action:{startsWith:'RESERVATION_'},changes:{path:['reservation','id'],equals:id}};
  const [total,rows]=await Promise.all([db.auditEvent.count({where}),db.auditEvent.findMany({where,select:{id:true,action:true,occurredAt:true,actor:{select:employee},changes:true},orderBy:[{occurredAt:'desc'},{id:'desc'}],skip:(page-1)*limit,take:limit})]);return {total,page,limit,rows};
}
export async function listSales(db,actor,{q,branchId,from,to,page,limit}){
  const where={...itemScope(actor),...(branchId&&{branchId}),...(from||to?{soldAt:{...(from&&{gte:new Date(from)}),...(to&&{lt:new Date(to)})}}:{}),...(q&&{OR:[{item:searchItem(q)},{snapshot:{path:['name'],string_contains:q}},{snapshot:{path:['sku'],string_contains:q}},...(uuid.test(q)?[{id:q}]:[])]})};
  return db.$transaction(async tx=>{const [total,rows,aggregate]=await Promise.all([tx.offlineSale.count({where}),tx.offlineSale.findMany({where,include:salesInclude,orderBy:[{soldAt:'desc'},{id:'desc'}],skip:(page-1)*limit,take:limit}),tx.offlineSale.aggregate({where,_sum:{originalPriceKopecks:true,discountKopecks:true,priceKopecks:true}})]);return json({total,page,limit,rows,totals:aggregate._sum});},{isolationLevel:'RepeatableRead'});
}
export async function saleDetail(db,actor,id){const row=await db.offlineSale.findFirst({where:{id,...itemScope(actor)},include:{...salesInclude,reservation:{select:{origin:true}},accountLink:{select:{id:true}}}});if(!row)reject(404);const {reservation,accountLink,...sale}=row,recent=Date.now()-+row.soldAt<=1800000&&row.employeeId===actor.id;return json({...sale,canIssueClaim:!accountLink&&(!reservation||reservation.origin==='EMPLOYEE')&&(actor.role!=='STAFF'||recent),requiresClaimProof:!recent});}
export async function tradeCandidates(db,actor,{q,branchId,page,limit,kind}){
  const where={...itemScope(actor),branch:{...itemScope(actor).branch,active:true},...(branchId&&{branchId}),status:'AT_BRANCH',priceKopecks:{gt:0},currency:'RUB',product:{status:kind==='reserve'?'PUBLISHED':{not:'ARCHIVED'},...(kind==='reserve'&&{category:{status:'PUBLISHED'}})},reservations:{none:{status:'ACTIVE'}},...noOpenTransfer,AND:[...(kind==='reserve'?[publicStock]:[]),...(q?[searchItem(q)]:[])]};
  const [total,rows]=await db.$transaction([db.item.count({where}),db.item.findMany({where,include:itemInclude,orderBy:[{sku:'asc'},{id:'asc'}],skip:(page-1)*limit,take:limit})]);return {total,page,limit,rows:rows.map(tradeItem)};
}
