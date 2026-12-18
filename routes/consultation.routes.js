import { requireCommerce } from '../services/commerce.service.js';
import {z} from 'zod';
import {uuid,parse} from './admin-reservations.routes.js';
import {text,optional,phone,requestLimit} from './fittings.routes.js';
import {reject} from '../services/auth.service.js';
import {createConsultation} from '../services/consultation.service.js';
export const consultationInput=z.strictObject({operationId:uuid,firstName:text(80),phone:phone.optional(),email:z.string().trim().toLowerCase().max(254).email().optional(),preferredContactMethod:z.enum(['PHONE','EMAIL']),topic:text(150),comment:optional(1000),itemId:uuid.optional(),preferredBranchId:uuid.optional(),consentVersionId:uuid,consent:z.literal(true)}).refine(v=>v.preferredContactMethod==='PHONE'?!!v.phone:!!v.email);
export function attachConsultations(api,db,security,env){api.get('/consultations/context',async(req,res)=>{requireCommerce('consultations',env);res.json({branches:await db.branch.findMany({where:{active:true},select:{id:true,name:true,address:true},orderBy:{name:'asc'}})});});api.post('/consultations',requestLimit,async(req,res)=>{res.status(201).json(await createConsultation(db,req.session,parse(consultationInput,req.body),security,req.id,env));});}
