import {issueSaleClaim} from '../services/account-claim.service.js';
import { z } from 'zod';
import { createSale } from '../services/offline-sale.service.js';
import { listSales, saleDetail } from '../services/trade-read.service.js';
import { filters, uuid, money, parse, respond } from './admin-reservations.routes.js';
const int=z.number().int().positive();
export const saleInput=z.strictObject({itemId:uuid,operationId:uuid,reservationId:uuid.optional(),confirmationCode:z.string().trim().toUpperCase().regex(/^[A-F0-9]{16}$/).optional(),
 version:int,settingsVersion:int,expectedBaseKopecks:money,expectedCatalogKopecks:money,expectedTotalKopecks:money,
 discountMode:z.enum(['percent','rubles','total']),discountValue:z.string().regex(/^\d{1,16}$/),discountReason:z.string().trim().max(300).refine(v=>!v.includes('\0')),
 paymentMethod:z.enum(['CASH','CARD'])}).refine(v=>Boolean(v.reservationId)===Boolean(v.confirmationCode));
const date=z.iso.datetime({offset:true});
const query=z.strictObject({...filters,from:date.optional(),to:date.optional()}).refine(v=>!v.from||!v.to||new Date(v.from)<new Date(v.to));
export function attachSales(api,db,guard,security){
  api.get('/sales',guard.requireEmployee,async(req,res)=>res.json(await listSales(db,req.employee,parse(query,req.query))));
  api.get('/sales/:id',guard.requireEmployee,async(req,res)=>res.json(await saleDetail(db,req.employee,parse(uuid,req.params.id))));
  api.post('/sales/:id/claim',guard.requireEmployee,guard.requireCsrf,async(req,res)=>{const body=parse(z.strictObject({reason:z.string().trim().max(300).optional()}),req.body);res.set('Cache-Control','no-store').json(await issueSaleClaim(db,req.adminSession,parse(uuid,req.params.id),body.reason,security));});
  api.post('/sales',guard.requireEmployee,guard.requireCsrf,async(req,res)=>await respond(res,()=>createSale(db,req.adminSession,parse(saleInput,req.body),req.id,security)));
}
