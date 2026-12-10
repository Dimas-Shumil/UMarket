import {sendFittingPhoto} from './fitting-media.js';
import {z} from 'zod';
import {rateLimit} from 'express-rate-limit';
import {uuid,parse} from './admin-reservations.routes.js';
import {reject} from '../services/auth.service.js';
import {fittingContext,createFitting,buyerFitting,recoverFitting,cancelFitting,fittingDto} from '../services/fitting.service.js';
export const phone=z.string().trim().max(24).regex(/^\+?[\d\s()-]+$/).transform(v=>v.replace(/\D/g,'')).refine(v=>/^[78]\d{10}$/.test(v)).transform(v=>'+7'+v.slice(1));
export const text=max=>z.string().trim().min(1).max(max).refine(v=>!/[\u0000-\u001f\u007f]/.test(v));
export const optional=max=>z.string().trim().max(max).refine(v=>!v.includes('\0')).optional();
export const fittingInput=z.strictObject({operationId:uuid,itemId:uuid,destinationBranchId:uuid,requestedVisitAt:z.iso.datetime({offset:true}),firstName:text(80),phone,comment:optional(500),consentVersionId:uuid,consent:z.literal(true)});
export const requestLimit=rateLimit({windowMs:900000,limit:5,standardHeaders:'draft-8',legacyHeaders:false});
export function attachFittings(api,db,security,env){api.get('/fittings/context',async(req,res)=>{if(env.NODE_ENV==='production')reject(503);res.json(await fittingContext(db,req.session,parse(uuid,req.query.itemId)));});api.post('/fittings',requestLimit,async(req,res)=>{if(env.NODE_ENV==='production')reject(503);const {row,replay}=await createFitting(db,req.session,parse(fittingInput,req.body),security,req.id);res.status(replay?200:201).json(fittingDto(row,security));});api.get('/fittings/operations/:id',async(req,res)=>res.json(fittingDto(await recoverFitting(db,req.session,parse(uuid,req.params.id)),security)));api.get('/fittings/:id/media/:assetId/thumb.webp',async(req,res)=>{const row=await buyerFitting(db,req.session,parse(uuid,req.params.id));await sendFittingPhoto(res,row,parse(uuid,req.params.assetId),env);});api.get('/fittings/:id',async(req,res)=>res.json(fittingDto(await buyerFitting(db,req.session,parse(uuid,req.params.id)),security)));api.post('/fittings/:id/cancel',async(req,res)=>res.json(fittingDto(await cancelFitting(db,req.session,parse(uuid,req.params.id),parse(z.strictObject({operationId:uuid}),req.body),security,req.id),security)));}
