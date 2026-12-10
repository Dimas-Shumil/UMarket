import { z } from 'zod';
import { createMediaService } from '../services/media.service.js';
import { receiveImage } from '../middleware/media-upload.js';
import { requireOwner } from './admin-staff.routes.js';
import { reject } from '../services/auth.service.js';
import { CatalogConflict } from '../services/admin-catalog-policy.js';
import { limits, variants, uuidPattern } from '../config/media.js';
export const galleryInput=z.strictObject({version:z.number().int().positive(),operationId:z.uuid().transform(v=>v.toLowerCase()),media:z.array(z.strictObject({assetId:z.uuid().transform(v=>v.toLowerCase()),altText:z.string().trim().max(300)})).max(limits.gallery)}).refine(v=>new Set(v.media.map(m=>m.assetId)).size===v.media.length);
const id=v=>{if(!uuidPattern.test(v))reject(404);return v.toLowerCase();};
const variant=v=>{if(!Object.hasOwn(variants,v))reject(404);return v;};
const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){if(e instanceof CatalogConflict||['P2002','P2003','P2034'].includes(e.code))return res.status(409).json({error:{code:'MEDIA_CONFLICT',message:e instanceof CatalogConflict?e.message:'Конфликт данных. Обновите галерею.'}});if(e.status===422)return res.status(422).json({error:{code:'INVALID_IMAGE',message:'Не удалось обработать фото. Проверьте формат, разрешение и целостность файла.'}});throw e;}};
export function attachMedia(api,db,guard,env){
  const service = createMediaService(db, env);
  for (const [kind, base, auth] of [
    ['product', '/products/:catalogId/media', [guard.requireEmployee, requireOwner]],
    ['item', '/items/:catalogId/media', [guard.requireEmployee]]
  ]) {
    api.get(base,...auth,wrap(async(req,res)=>res.json(await service.get(req.adminSession,kind,id(req.params.catalogId)))));
    api.post(base+'/uploads',...auth,guard.requireCsrf,wrap(async(req,res)=>{
      const targetId=id(req.params.catalogId),operationId=id(req.get('x-upload-id')||'');
      await service.authorizeUpload(req.adminSession,kind,targetId);
      const result=await receiveImage(req,res,service.storage,(input,temp)=>service.upload(req.adminSession,kind,targetId,input,operationId,temp,req.id));
      res.status(201).json(result);
    }));
    api.put(base,...auth,guard.requireCsrf,wrap(async(req,res)=>{const parsed=galleryInput.safeParse(req.body);if(!parsed.success)reject(400);res.json(await service.save(req.adminSession,kind,id(req.params.catalogId),parsed.data,req.id));}));
    api.delete(base+'/uploads/:assetId',...auth,guard.requireCsrf,wrap(async(req,res)=>{await service.cancel(req.adminSession,kind,id(req.params.catalogId),id(req.params.assetId),req.id);res.sendStatus(204);}));
    api.get(base+'/preview/:assetId/:variant.webp',...auth,wrap(async(req,res)=>{const file=await service.preview(req.adminSession,kind,id(req.params.catalogId),id(req.params.assetId),variant(req.params.variant));res.set('Cache-Control','no-store').type('image/webp').sendFile(file,{cacheControl:false});}));
  }
  api.get('/items/:catalogId/trade-photo/:assetId/:variant.webp',guard.requireEmployee,wrap(async(req,res)=>{
    const file=await service.tradePhoto(req.adminSession,id(req.params.catalogId),id(req.params.assetId),variant(req.params.variant));
    res.set('Cache-Control','no-store').type('image/webp').sendFile(file,{cacheControl:false});
  }));
  return service;
}
export function attachPublicMedia(app,service){app.get('/media/:assetId/:variant.webp',async(req,res)=>{const file=await service.publicFile(id(req.params.assetId),variant(req.params.variant));res.set('Cache-Control','public, max-age=0, must-revalidate').type('image/webp').sendFile(file,{cacheControl:false});});}
