import {refundReadSelect,refundSummary} from './refunds/refund-policy.js';
import {paidPickupDays} from './fulfillment/fulfillment-policy.js';
import {reject} from './auth.service.js';
import {buyerOrderInclude,orderDto} from './order.service.js';
import {fittingDto,fittingInclude} from './fitting.service.js';
import {jsonSafe} from './order-policy.js';
import {orderOwnerWhere,liveOrders,collectionScope} from './account-policy.js';
import {consumerSnapshot} from './account-history.service.js';
import {validLink,docDto} from './account-documents.service.js';
export {listDocuments} from './account-documents.service.js';
const terminal=['COMPLETED','CANCELLED'];
const statusWhere=s=>s==='active'?{status:{notIn:terminal}}:s==='completed'?{status:'COMPLETED'}:s==='cancelled'?{status:'CANCELLED'}:{};
const sort=(field,q)=>[{[field]:q.sort==='oldest'?'asc':'desc'},{id:'asc'}];
const page=async (model,where,q,options,project)=>{const [total,rows]=await Promise.all([model.count({where}),model.findMany({where,...options,skip:(q.page-1)*q.limit,take:q.limit})]);return jsonSafe({total,page:q.page,limit:q.limit,rows:rows.map(project)});};
const docInclude={include:{asset:true},orderBy:[{position:'asc'},{id:'asc'}]};
const photoInclude={include:{asset:true}};
export const purchaseInclude={branch:{select:{name:true}},historyMedia:{include:{asset:true},orderBy:[{position:'asc'},{id:'asc'}]},historyDocuments:docInclude,reservation:{include:{orderItem:{include:{order:{select:{id:true,number:true}},media:photoInclude,historyDocuments:docInclude}},fittingRequest:{include:{media:photoInclude}}}}};
export function purchasePhotos(row){
 if(row.historyMedia.length)return row.historyMedia.filter(validLink).map(x=>({...x,source:'SALE'}));
 const l=row.reservation?.orderItem,f=row.reservation?.fittingRequest;
 return (l?.media??f?.media??[]).filter(validLink).map(x=>({...x,source:l?'ORDER':'FITTING'}));
}
export function purchaseDocuments(row){return [...new Map([...(row.reservation?.orderItem?.historyDocuments??[]),...row.historyDocuments].filter(validLink).map(x=>[x.assetId,x])).values()];}
export function purchaseDto(row){const line=row.reservation?.orderItem,fit=row.reservation?.fittingRequest;return jsonSafe({id:row.id,soldAt:row.soldAt,priceKopecks:row.priceKopecks,currency:row.currency,branch:row.branch,snapshot:consumerSnapshot({...line?.snapshot,...fit?.snapshot,...row.snapshot}),source:line?{type:'ORDER',id:line.order.id,number:line.order.number}:fit?{type:'FITTING',id:fit.id,number:fit.number}:{type:'OFFLINE'},photos:purchasePhotos(row).map(x=>({assetId:x.assetId,source:x.source,url:`/api/account/collection/${row.id}/media/${x.assetId}/thumb.webp`,fullUrl:`/api/account/collection/${row.id}/media/${x.assetId}/full.webp`})),documents:purchaseDocuments(row).map(docDto)});}
const consultationSelect={id:true,number:true,topic:true,createdAt:true,updatedAt:true,status:true,preferredContactMethod:true,preferredBranch:{select:{name:true}},assignedBranch:{select:{name:true}}};
export async function accountOrder(db,customerId,id,security){const row=await db.order.findFirst({where:{id,...orderOwnerWhere(customerId)},include:buyerOrderInclude});if(!row)reject(404);const dto=orderDto(row,security,await paidPickupDays(db));
 if(dto.paymentState==='PAID_ONLINE'){
  const payment=await db.payment.findFirst({where:{orderId:id,status:'SUCCEEDED'},include:{refunds:refundReadSelect}});
  if(payment){const summary=refundSummary(payment);dto.refunds={returnedKopecks:summary.returnedKopecks,pendingKopecks:summary.pendingKopecks,history:summary.history.map(({amountKopecks,status,createdAt})=>({amountKopecks,status,createdAt}))};if(dto.fulfillmentMethod==='PICKUP'&&payment.refunds.some(r=>r.events[0]?.status!=='CANCELLED'))delete dto.pickupCode;}
 }
 return dto;}
export async function accountFitting(db,customerId,id,security){const row=await db.fittingRequest.findFirst({where:{id,customerId},include:fittingInclude});if(!row)reject(404);return fittingDto(row,security);}
export async function accountConsultation(db,customerId,id){const row=await db.consultationRequest.findFirst({where:{id,customerId},select:consultationSelect});if(!row)reject(404);return row;}
export async function accountPurchase(db,customerId,id){const row=await db.offlineSale.findFirst({where:{id,...collectionScope(customerId)},include:purchaseInclude});if(!row)reject(404);return row;}
export async function listAccount(db,customerId,kind,q,security){return db.$transaction(async tx=>{
 switch(kind){
 case 'orders':{const days=await paidPickupDays(tx);return page(tx.order,{AND:[orderOwnerWhere(customerId),statusWhere(q.status)]},q,{include:buyerOrderInclude,orderBy:sort('createdAt',q)},r=>orderDto(r,security,days));}
 case 'fittings':return page(tx.fittingRequest,{customerId,...statusWhere(q.status)},q,{include:fittingInclude,orderBy:sort('createdAt',q)},r=>fittingDto(r,security));
 case 'consultations':return page(tx.consultationRequest,{customerId,...statusWhere(q.status)},q,{select:consultationSelect,orderBy:sort('createdAt',q)},r=>r);
 case 'collection':return page(tx.offlineSale,{AND:[collectionScope(customerId),...(q.category?[{snapshot:{path:['categorySlug'],equals:q.category}}]:[])]},q,{include:purchaseInclude,orderBy:sort('soldAt',q)},purchaseDto);
 default:reject(404);
 }
},{isolationLevel:'RepeatableRead'});}
export async function overview(db,customerId,security){return db.$transaction(async tx=>{
 const o={AND:[orderOwnerWhere(customerId),liveOrders]},f={customerId,status:{notIn:terminal}},c={customerId,status:'WAITING_CUSTOMER'};
 const [profile,orders,fittings,collection,favorites,activeOrders,activeFittings,consultations,recent]=await Promise.all([
 tx.customerProfile.findUniqueOrThrow({where:{id:customerId},select:{firstName:true}}),tx.order.count({where:o}),tx.fittingRequest.count({where:f}),tx.offlineSale.count({where:collectionScope(customerId)}),tx.favorite.count({where:{list:{customerId}}}),
 tx.order.findMany({where:o,include:buyerOrderInclude,orderBy:{createdAt:'desc'},take:10}),tx.fittingRequest.findMany({where:f,include:fittingInclude,orderBy:{createdAt:'desc'},take:10}),tx.consultationRequest.findMany({where:c,select:consultationSelect,orderBy:{createdAt:'desc'},take:10}),tx.offlineSale.findMany({where:collectionScope(customerId),include:purchaseInclude,orderBy:[{soldAt:'desc'},{id:'asc'}],take:4})]);
 const days=await paidPickupDays(tx);
 return {profile,counts:{orders,fittings,collection,favorites},orders:activeOrders.map(x=>orderDto(x,security,days)),fittings:activeFittings.map(x=>fittingDto(x,security)),consultations,recent:recent.map(purchaseDto)};
},{isolationLevel:'RepeatableRead'});}
export async function accountDocument(db,customerId,id){const link=await db.orderItemDocument.findFirst({where:{id,orderItem:{order:{is:orderOwnerWhere(customerId)}}},include:{asset:true}})??await db.offlineSaleDocument.findFirst({where:{id,sale:{is:collectionScope(customerId)}},include:{asset:true}});if(!link||!validLink(link))reject(404);return link;}
