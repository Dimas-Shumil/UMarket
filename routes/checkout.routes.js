import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { reject } from '../services/auth.service.js';
import { checkoutQuote } from '../services/checkout.service.js';
import { MAX_ITEMS } from '../services/order-policy.js';
export const uuid=z.uuid().transform(v=>v.toLowerCase());
export const fulfillment={lineIds:z.array(uuid).min(1).max(MAX_ITEMS).refine(a=>new Set(a).size===a.length),fulfillmentMethod:z.enum(['PICKUP','SHIPPING']),pickupBranch:z.string().min(1).max(128).optional(),deliveryMode:z.enum(['SPLIT_SHIPPING','CONSOLIDATED_SHIPPING']).optional()};
export const validFulfillment=v=>(v.fulfillmentMethod==='PICKUP')===!!v.pickupBranch&&(v.fulfillmentMethod==='SHIPPING'||!v.deliveryMode);
export const parseOrder=(schema,value)=>{const parsed=schema.safeParse(value);if(!parsed.success)reject(400);return parsed.data;};
export const orderLimit=(limit)=>rateLimit({windowMs:15*60_000,limit,standardHeaders:'draft-8',legacyHeaders:false,handler:(_req,res)=>res.status(429).json({error:{code:'TOO_MANY_REQUESTS',message:'Слишком много попыток.'}})});
export const orderResponse=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){if(e.orderConflict||['P2002','P2034','P2003','P2004'].includes(e.code))return res.status(409).json({ok:false,error:{code:'ORDER_CONFLICT',message:e.orderConflict?e.message:'Данные изменились. Повторите проверку.',...(e.orderConflict&&{details:e.details})},requestId:req.id});throw e;}};
export function attachCheckout(api,db,security,env){
  const schema=z.strictObject(fulfillment).refine(validFulfillment);
  const byOwner=rateLimit({windowMs:15*60_000,limit:30,keyGenerator:req=>security.digest('checkout-rate-v1',req.session?.userId||req.session?.id||'missing'),standardHeaders:'draft-8',legacyHeaders:false});
  api.post('/checkout/quote',orderLimit(60),byOwner,orderResponse(async(req,res)=>{
    if(env.NODE_ENV==='production')reject(503); // 08.2–09 must be accepted before opening orders publicly
    res.json(await checkoutQuote(db,req.session,parseOrder(schema,req.body),security));
  }));
}
