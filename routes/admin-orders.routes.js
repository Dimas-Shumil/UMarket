import {attachRefunds} from './refunds.routes.js';
import {paidOrderOperation,recoverFulfillment,validateFulfillmentInput} from '../services/fulfillment/fulfillment.service.js';
import { z } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { filters,pagination,uuid,parse,respond } from './admin-reservations.routes.js';
import { reject } from '../services/auth.service.js';
import { listOrders,orderDetail,orderSummary,orderHistory,deliveryQuoteHistory,branchIds,loadAdminOrder,canSeeLine } from '../services/order-read.service.js';
import { adminOrderOperation,quoteOrderPrice,recoverAdminOrderOperation } from '../services/admin-order.service.js';
import { mediaStorage } from '../lib/media-storage.js';
import { publicImagePath } from '../services/catalog.service.js';
const text=max=>z.string().trim().min(1).max(max).refine(v=>!/[\u0000-\u001f\u007f]/.test(v));
const amount=z.string().regex(/^[0-9]{1,19}$/).refine(v=>BigInt(v)<=9223372036854775807n);
const statuses=z.enum(['PENDING_CONFIRMATION','CONFIRMED','PROCESSING','READY_FOR_PICKUP','COMPLETED','CANCELLED']);
const date=z.iso.datetime({offset:true});
const list=z.strictObject({...filters,status:statuses.optional(),fulfillmentMethod:z.enum(['PICKUP','SHIPPING']).optional(),from:date.optional(),to:date.optional(),sort:z.enum(['newest','oldest','due']).optional()}).refine(v=>!v.from||!v.to||new Date(v.from)<new Date(v.to));
const version=z.number().int().positive(),base={operationId:uuid,version};
const lines=z.array(z.strictObject({lineId:uuid,discountMode:z.enum(['percent','rubles','total']),discountValue:amount,reason:z.string().trim().max(300)})).min(1).max(20);
const phone=z.string().trim().regex(/^\+7\d{10}$/);
const shipment=z.strictObject({branchId:uuid,carrierName:text(120),shippingMethod:text(120),deliveryKopecks:amount,expectedDeliveryFrom:date,expectedDeliveryTo:date});
const schemas={ISSUE_RESOLVE:z.strictObject({...base,reason:text(300)}),LOGISTICS_PLAN:z.strictObject({...base,mode:z.enum(['PICKUP','SPLIT_SHIPPING','CONSOLIDATED_SHIPPING']),branchId:uuid,expectedArrivalAt:date.optional(),reason:text(300).optional()}),LOGISTICS_EXTEND:z.strictObject({...base,hours:z.number().int().min(1).max(168),reason:text(300)}),DELIVERY_QUOTE:z.strictObject({...base,shipments:z.array(shipment).min(1).max(20)}),CONFIRM:z.strictObject(base),REJECT:z.strictObject({...base,reason:text(300),cancelReason:z.enum(['ITEM_UNAVAILABLE','ITEM_DAMAGED'])}),PROCESS:z.strictObject(base),READY:z.strictObject(base),PRICE:z.strictObject({...base,lines,proof:z.string().regex(/^[a-f0-9]{64}$/)}),CONTACTS:z.strictObject({...base,firstName:text(80),lastName:z.string().trim().max(80),phone,email:z.string().trim().toLowerCase().max(254).email(),reason:text(300)}),COMPLETE:z.strictObject({...base,confirmationCode:z.string().trim().toUpperCase().regex(/^[0-9A-F]{16}$/),expectedTotalKopecks:amount,paymentMethod:z.enum(['CASH','CARD']),paymentReceived:z.literal(true)}),ADMIN_CANCEL:z.strictObject({...base,reason:text(300)})};
export function attachAdminOrders(api,db,guard,security,env){
 attachRefunds(api,db,guard,env);
 const auth=guard.requireEmployee,csrf=guard.requireCsrf,id=req=>parse(uuid,req.params.id);
 api.get('/orders',auth,async(req,res)=>res.json(await listOrders(db,req.employee,parse(list,req.query))));
 api.get('/orders/summary',auth,async(req,res)=>res.json(await orderSummary(db,req.employee)));
 api.get('/orders/:id',auth,async(req,res)=>res.json(await orderDetail(db,req.employee,id(req),env)));
 api.get('/orders/:id/history',auth,async(req,res)=>res.json(await orderHistory(db,req.employee,id(req),parse(z.strictObject(pagination),req.query))));
 api.get('/orders/:id/delivery-quotes',auth,async(req,res)=>res.json(await deliveryQuoteHistory(db,req.employee,id(req),parse(z.strictObject(pagination),req.query))));
 api.get('/orders/:id/issues',auth,async(req,res)=>res.json((await orderDetail(db,req.employee,id(req),env)).issues));
 api.get('/orders/:id/operations/:operationId',auth,async(req,res)=>await respond(res,()=>recoverAdminOrderOperation(db,req.employee,id(req),parse(uuid,req.params.operationId),security)));
 api.post('/orders/:id/paid-fulfillment',auth,csrf,async(req,res)=>await respond(res,()=>paidOrderOperation(db,req.adminSession,id(req),validateFulfillmentInput(req.body),req.id,security,env)));
 api.get('/orders/:id/paid-fulfillment/:operationId',auth,async(req,res)=>await respond(res,()=>recoverFulfillment(db,req.employee,id(req),parse(uuid,req.params.operationId))));
 api.post('/orders/:id/price-quote',auth,csrf,async(req,res)=>await respond(res,()=>quoteOrderPrice(db,req.adminSession,id(req),parse(z.strictObject({lines}),req.body),security)));
 for(const [suffix,action] of [['issues/:issueId/resolve','ISSUE_RESOLVE'],['logistics/plan','LOGISTICS_PLAN'],['logistics/extend-hold','LOGISTICS_EXTEND'],['delivery-quotes','DELIVERY_QUOTE'],['items/:lineId/confirm','CONFIRM'],['items/:lineId/reject','REJECT'],['start-processing','PROCESS'],['ready-for-pickup','READY'],['price-adjustments','PRICE'],['contacts','CONTACTS'],['complete','COMPLETE'],['cancel','ADMIN_CANCEL']]){
  api.post('/orders/:id/'+suffix,auth,csrf,async(req,res)=>await respond(res,()=>adminOrderOperation(db,req.adminSession,id(req),action,{...parse(schemas[action],req.body),...(req.params.lineId&&{lineId:parse(uuid,req.params.lineId)}),...(req.params.issueId&&{issueId:parse(uuid,req.params.issueId)})},req.id,security)));
 }
 api.get('/orders/:id/media/:assetId/thumb.webp',auth,async(req,res)=>{
   const ids=await branchIds(db,req.employee),row=await loadAdminOrder(db,req.employee,id(req),ids),assetId=parse(uuid,req.params.assetId);
   const link=row.items.filter(l=>canSeeLine(req.employee,ids,row,l)).flatMap(l=>l.media).find(m=>m.assetId===assetId),asset=link?.asset;
   if(!asset||asset.state!=='READY'||asset.checksum!==link.checksum)reject(404);
   if(asset.storageKind==='UPLOAD'){let file;try{file=await mediaStorage(env).file(asset.id,'thumb');}catch{reject(404);}res.type('image/webp').sendFile(file,{cacheControl:false});}
   else{const image=publicImagePath({...asset,access:'PUBLIC'});if(!image)reject(404);let bytes;try{bytes=await readFile(path.join(fileURLToPath(new URL('../',import.meta.url)),image));}catch{reject(404);}if(createHash('sha256').update(bytes).digest('hex')!==link.checksum)reject(404);res.type(asset.mimeType).send(bytes);}
 });
}
