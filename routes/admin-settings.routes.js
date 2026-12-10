import { z } from 'zod';
import { readSettings, changeSettings } from '../services/trade-settings.service.js';
import { parse, respond } from './admin-reservations.routes.js';
const hours=z.number().int().min(1).max(720), limit=z.number().int().min(0).max(9999), version=z.number().int().positive();
const schemas={delivery:z.strictObject({version,carriers:z.array(z.string().trim().min(1).max(120).refine(v=>!/[\u0000-\u001f\u007f]/.test(v))).max(30).refine(a=>new Set(a).size===a.length),quoteValidHours:hours,preparationMinDays:z.number().int().min(1).max(30),preparationMaxDays:z.number().int().min(1).max(30)}).refine(v=>v.preparationMinDays<=v.preparationMaxDays),reservations:z.strictObject({version,purchaseHours:hours,fittingHours:hours,pickupHours:hours,transferArrivalHours:hours.optional(),confirmationMinutes:hours.optional(),maxPendingHours:z.number().int().min(1).max(72).optional(),deferredOrderHours:hours.optional(),paidPickupDays:z.number().int().min(1).max(30).optional(),fittingMaxActive:z.number().int().min(1).max(20).optional(),fittingHorizonDays:z.number().int().min(1).max(30).optional(),fittingLateMinutes:z.number().int().min(1).max(120).optional(),fittingVisitMinutes:z.number().int().min(1).max(240).optional(),fittingExtensionHours:z.number().int().min(1).max(24).optional()}),sales:z.strictObject({version,staffDiscountLimitBps:limit,managerDiscountLimitBps:limit}).refine(v=>v.staffDiscountLimitBps<=v.managerDiscountLimitBps)};
export function attachTradeSettings(api,db,guard){
  for(const [kind,schema] of Object.entries(schemas)){
    api.get('/settings/'+kind,guard.requireEmployee,async(_req,res)=>res.json(await readSettings(db,kind)));
    api.patch('/settings/'+kind,guard.requireEmployee,guard.requireCsrf,async(req,res)=>await respond(res,()=>changeSettings(db,req.adminSession,kind,parse(schema,req.body),req.id)));
  }
}
