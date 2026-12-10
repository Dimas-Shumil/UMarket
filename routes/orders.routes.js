import { z } from 'zod';
import { uuid, fulfillment, validFulfillment, parseOrder, orderResponse, orderLimit } from './checkout.routes.js';
import { createOrder, recoverOrder, getOrder, cancelOrder, decideDelivery, changeOrderDeliveryAddress, orderDto } from '../services/order.service.js';
import { guestCookie, issueGuestCookie } from '../services/order-access.service.js';
import { reject } from '../services/auth.service.js';
import { mediaStorage } from '../lib/media-storage.js';
import { publicImagePath } from '../services/catalog.service.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const text=(max)=>z.string().trim().min(1).max(max).refine(v=>!/[\u0000-\u001f\u007f]/.test(v));
const optional=(max)=>z.string().trim().max(max).refine(v=>!v.includes('\0')).optional();
const phone=z.string().trim().max(24).regex(/^\+?[\d\s()-]+$/).transform(v=>v.replace(/\D/g,'')).refine(v=>/^[78]\d{10}$/.test(v)).transform(v=>'+7'+v.slice(1));
const address=z.strictObject({region:text(150),city:text(150),postal:z.string().regex(/^\d{6}$/),street:text(150),house:text(150),apartment:optional(80),deliveryComment:optional(500)});
export const orderInput=z.strictObject({...fulfillment,operationId:uuid,quote:z.string().max(16000),firstName:text(80),lastName:optional(80),phone,email:z.string().trim().toLowerCase().max(254).email(),paymentMethod:z.enum(['CARD_ONLINE','SBP','CASH','CARD_PICKUP']),deliveryAddress:address.optional(),comment:optional(500),consentVersionId:uuid,consent:z.literal(true)}).refine(v=>validFulfillment(v)&&(v.fulfillmentMethod==='PICKUP'?!v.deliveryAddress:!!v.deliveryAddress&&['CARD_ONLINE','SBP'].includes(v.paymentMethod)));
export function attachOrders(api,db,security,env){
  const production=env.NODE_ENV==='production';
  const id=req=>{const parsed=uuid.safeParse(req.params.orderId);if(!parsed.success)reject(404);return parsed.data;};
  const secret=req=>guestCookie(req,id(req),production);
  api.post('/orders',orderLimit(50),orderResponse(async(req,res)=>{
    if(production)reject(503);
    const {row,replay}=await createOrder(db,req.session,parseOrder(orderInput,req.body),security,req.id);
    issueGuestCookie(res,row,security,production);res.status(replay?200:201).json(orderDto(row,security));
  }));
  api.get('/orders/operations/:operationId',orderLimit(50),orderResponse(async(req,res)=>{
    const operationId=parseOrder(uuid,req.params.operationId),row=await recoverOrder(db,req.session,operationId,security);
    issueGuestCookie(res,row,security,production);res.json(orderDto(row,security));
  }));
  api.get('/orders/:orderId',orderLimit(100),orderResponse(async(req,res)=>{
    const row=await getOrder(db,id(req),req.session,secret(req),security);res.json(orderDto(row,security));
  }));
  api.post('/orders/:orderId/cancel',orderLimit(30),orderResponse(async(req,res)=>{
    const {operationId}=parseOrder(z.strictObject({operationId:uuid}),req.body);
    const row=await cancelOrder(db,id(req),req.session,secret(req),operationId,security,req.id);res.json(orderDto(row,security));
  }));
  api.post('/orders/:orderId/delivery/address-change',orderLimit(30),orderResponse(async(req,res)=>{
    const input=parseOrder(z.strictObject({operationId:uuid,version:z.number().int().positive(),address}),req.body);
    res.json(orderDto(await changeOrderDeliveryAddress(db,id(req),req.session,secret(req),input,security,req.id),security));
  }));
  api.post('/orders/:orderId/delivery/decision',orderLimit(30),orderResponse(async(req,res)=>{
    const input=parseOrder(z.strictObject({operationId:uuid,quoteId:uuid,accepted:z.boolean()}),req.body);
    res.json(orderDto(await decideDelivery(db,id(req),req.session,secret(req),input,security,req.id),security));
  }));
  api.get('/orders/:orderId/media/:assetId/thumb.webp',orderResponse(async(req,res)=>{
    const row=await getOrder(db,id(req),req.session,secret(req),security),assetId=parseOrder(uuid,req.params.assetId);
    const link=row.items.flatMap(l=>l.media).find(m=>m.assetId===assetId),asset=link?.asset;
    if(!asset||asset.state!=='READY'||asset.checksum!==link.checksum)reject(404);
    if(asset.storageKind==='UPLOAD'){
      let file;try{file=await mediaStorage(env).file(asset.id,'thumb');}catch{reject(404);}
      res.type('image/webp').sendFile(file,{cacheControl:false});
    }else{
      const image=publicImagePath({...asset,access:'PUBLIC'});if(!image)reject(404);
      const file=path.join(fileURLToPath(new URL('../',import.meta.url)),image);let bytes;try{bytes=await readFile(file);}catch{reject(404);}
      if(createHash('sha256').update(bytes).digest('hex')!==link.checksum)reject(404);res.type(asset.mimeType).send(bytes);
    }
  }));
}
