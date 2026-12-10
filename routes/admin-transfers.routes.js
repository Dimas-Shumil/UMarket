import { z } from 'zod';
import { createTransfer, changeTransfer } from '../services/transfer.service.js';
import { listTransfers, transferDetail, transferHistory, transferCandidates, transferBranches } from '../services/transfer-read.service.js';
import { purposes, issues, transferStatuses } from '../services/transfer-policy.js';
import { parse, respond, uuid, pagination } from './admin-reservations.routes.js';
const text=max=>z.string().trim().min(1).max(max).refine(v=>!v.includes('\0'));
const date=z.iso.datetime({offset:true}).transform(s=>new Date(s).toISOString());
const version=z.number().int().positive(), base={version,operationId:uuid};
const create=z.strictObject({...base,itemId:uuid,destinationBranchId:uuid,purpose:z.enum(purposes),reason:text(300),comment:z.string().trim().max(1000).refine(v=>!v.includes('\0')).optional() ,expectedArrivalAt:date});
const query={...pagination,q:z.string().trim().max(200).refine(v=>!v.includes('\0')).optional(),sourceBranchId:uuid.optional()};
const receipt={damaged:z.boolean(),sku:text(120),uin:text(100).nullable()};
const commands={confirm:{},dispatch:{},receive:receipt,cancel:{reason:text(300)},return:{reason:text(300),expectedArrivalAt:date},'receive-return':receipt,issue:{issue:z.enum(issues),reason:text(300)},'resolve-issue':{reason:text(300)},reschedule:{reason:text(300),expectedArrivalAt:date}};
export function attachTransfers(api,db,guard,media,security){
 const auth=guard.requireEmployee,csrf=guard.requireCsrf;
 api.get('/transfers',auth,async(req,res)=>res.json(await listTransfers(db,req.employee,parse(z.strictObject({...query,destinationBranchId:uuid.optional(),status:z.enum(transferStatuses).optional(),purpose:z.enum(purposes).optional(),from:date.optional(),to:date.optional()}),req.query))));
 api.get('/transfers/:id',auth,async(req,res)=>res.json(await transferDetail(db,req.employee,parse(uuid,req.params.id))));
 api.get('/transfers/:id/history',auth,async(req,res)=>res.json(await transferHistory(db,req.employee,parse(uuid,req.params.id),parse(z.strictObject(pagination),req.query))));
 api.get('/transfer-branches',auth,async(req,res)=>res.json(await transferBranches(db,req.employee)));
 api.get('/transfer-candidates',auth,async(req,res)=>res.json(await transferCandidates(db,req.employee,parse(z.strictObject(query),req.query))));
 api.post('/transfers',auth,csrf,async(req,res)=>respond(res,()=>createTransfer(db,req.adminSession,parse(create,req.body),req.id)));
 for(const [command,fields] of Object.entries(commands))api.post('/transfers/:id/'+command,auth,csrf,async(req,res)=>respond(res,()=>changeTransfer(db,req.adminSession,parse(uuid,req.params.id),command,parse(z.strictObject({...base,...fields}),req.body),req.id,security)));
 if(media)for(const [kind,path] of [['transfer','/transfers/:id/photo/:assetId/:variant.webp'],['candidate','/transfer-candidates/:id/photo/:assetId/:variant.webp']])api.get(path,auth,async(req,res)=>{
   const file=await media.transferPhoto(req.adminSession,kind,parse(uuid,req.params.id),parse(uuid,req.params.assetId),parse(z.enum(['thumb','medium','large']),req.params.variant));
   res.set('Cache-Control','no-store').type('image/webp').sendFile(file,{cacheControl:false});
 });
}
