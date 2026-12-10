import { z } from 'zod';
import { createReservation, cancelReservation, editReservation, recoverReservationCode } from '../services/reservation.service.js';
import { listReservations, reservationDetail, reservationHistory, tradeCandidates } from '../services/trade-read.service.js';
import { reject } from '../services/auth.service.js';
export const uuid = z.uuid().transform(value => value.toLowerCase());
export const money = z.string().regex(/^[1-9]\d{0,15}$/).refine(v=>BigInt(v)<=BigInt(Number.MAX_SAFE_INTEGER));
const text = max=>z.string().trim().min(1).max(max).refine(v=>!v.includes('\0'));
const identity = {customerName:text(150), customerPhone:z.string().trim().regex(/^\+?[\d\s()\-]{7,25}$/).transform(v=>v.replace(/[^\d+]/g,'')).refine(v=>/^\+?\d{7,15}$/.test(v))};
const purpose = z.enum(['PURCHASE','FITTING','PICKUP']);
const createInput = z.strictObject({ itemId: uuid, operationId: uuid, purpose, ...identity });
const cancelInput = z.strictObject({ operationId: uuid });
const extendInput=z.strictObject({operationId:uuid,hours:z.number().int().min(1).max(24),reason:text(300)});
const identifyInput=z.strictObject({operationId:uuid,...identity,reservedPriceKopecks:money,reason:text(300)});
const page=(max,def)=>z.string().regex(/^\d{1,6}$/).transform(Number).pipe(z.number().int().min(1).max(max)).optional().transform(v=>v??def);
export const pagination={page:page(100000,1),limit:page(100,25)};
export const filters={...pagination,q:z.string().trim().max(200).refine(v=>!v.includes('\0')).optional(),branchId:uuid.optional()};
export function parse(schema, input) { const result=schema.safeParse(input); if(!result.success)reject(400);return result.data; }
export async function respond(res, work) {
  try {const outcome=await work();if(outcome.status===409)return res.status(409).json({error:{code:'TRADE_CONFLICT',message:outcome.message}});return res.status(outcome.status).json(outcome.result);}
  catch(error){if(!['P2002','P2034'].includes(error.code))throw error;return res.status(409).json({error:{code:'TRADE_CONFLICT',message:'Конфликт данных. Повторите операцию с тем же идентификатором.'}});}
}
export function attachReservations(api, db, guard, security) {
  const auth=guard.requireEmployee,csrf=guard.requireCsrf;
  api.get('/reservations',auth,async(req,res)=>res.json(await listReservations(db,req.employee,parse(z.strictObject({...filters,purpose:purpose.optional(),status:z.enum(['ACTIVE','CANCELLED','EXPIRED','COMPLETED','BLOCKED']).optional()}),req.query))));
  api.get('/reservations/:reservationId',auth,async(req,res)=>res.json(await reservationDetail(db,req.employee,parse(uuid,req.params.reservationId))));
  api.get('/reservations/:reservationId/history',auth,async(req,res)=>res.json(await reservationHistory(db,req.employee,parse(uuid,req.params.reservationId),parse(z.strictObject(pagination),req.query))));
  api.get('/trade-candidates',auth,async(req,res)=>res.json(await tradeCandidates(db,req.employee,parse(z.strictObject({...filters,kind:z.enum(['reserve','sale'])}),req.query))));
  api.post('/reservations', auth, csrf, async (req, res) => {
    await respond(res, () => createReservation(db, req.adminSession, parse(createInput, req.body), req.id,security));
  });
  api.post('/reservations/:reservationId/cancel', auth, csrf, async (req, res) => {
    const input = { ...parse(cancelInput, req.body), reservationId: parse(uuid, req.params.reservationId) };
    await respond(res, () => cancelReservation(db, req.adminSession, input, req.id));
  });
  api.post('/reservations/:reservationId/code',auth,csrf,async(req,res)=>{parse(z.strictObject({}),req.body);await respond(res,()=>recoverReservationCode(db,req.adminSession,parse(uuid,req.params.reservationId),req.id,security));});
  for(const [name,schema,action] of [['extend',extendInput,'EXTEND'],['identify',identifyInput,'IDENTIFY']])api.post('/reservations/:reservationId/'+name,auth,csrf,async(req,res)=>{
    const input={...parse(schema,req.body),reservationId:parse(uuid,req.params.reservationId)};
    await respond(res,()=>editReservation(db,req.adminSession,input,req.id,security,action));
  });
}
