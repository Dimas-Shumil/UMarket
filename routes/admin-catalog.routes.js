import { z } from 'zod';
import { filters, schemas } from '../controllers/admin-catalog.controller.js';
import { catalogList,catalogDetail,catalogItems,changeCatalog,CatalogConflict } from '../services/admin-catalog.service.js';
import { requireOwner } from './admin-staff.routes.js';
import { reject } from '../services/auth.service.js';
export function attachCatalog(api,db,guard) {
  api.param('catalogId',(_req,_res,next,id)=>{if(!z.uuid().safeParse(id).success) reject(404);next();});
  for(const [path,kind] of [['categories','category'],['collections','collection'],['products','product']]) {
    const base='/'+path, s=schemas(kind);
    api.use(base,guard.requireEmployee,requireOwner);
    api.get(base,async(req,res)=>{const parsed=filters.safeParse(req.query);if(!parsed.success)reject(400);res.json(await catalogList(db,kind,parsed.data));});
    api.get(base+'/:catalogId',async(req,res)=>res.json(await catalogDetail(db,kind,req.params.catalogId)));
    if(kind==='product')api.get(base+'/:catalogId/items',async(req,res)=>{const parsed=filters.safeParse(req.query);if(!parsed.success)reject(400);res.json(await catalogItems(db,req.params.catalogId,parsed.data));});
    const commands=[['post',base,'CREATED',s.create],['patch',base+'/:catalogId','UPDATED',s.patch],...Object.entries({publish:'PUBLISHED',unpublish:'UNPUBLISHED',archive:'ARCHIVED',restore:'RESTORED'}).map(([route,action])=>['post',base+'/:catalogId/'+route,action,s.revision])];
    if(kind!=='product') commands.push(['delete',base+'/:catalogId','DELETED',s.revision]);
    for(const [method,url,action,schema] of commands)api[method](url,guard.requireCsrf,async(req,res)=>{
      const parsed=schema.safeParse(req.body);
      if(!parsed.success)return res.status(400).json({error:{code:'INVALID_CATALOG',message:'Проверьте поля карточки.',fields:parsed.error.issues.map(i=>i.path.join('.'))}});
      try{res.status(action==='CREATED'?201:200).json(await changeCatalog(db,req.adminSession,kind,action,req.params.catalogId,parsed.data,req.id));}
      catch(error){if(error instanceof CatalogConflict||['P2002','P2003','P2034'].includes(error.code))return res.status(409).json({error:{code:'CATALOG_CONFLICT',message:error instanceof CatalogConflict?error.message:'Конфликт данных. Обновите карточку и проверьте значения.'}});throw error;}
    });
  }
}
