import express from 'express';
import {createApiRateLimiter} from '../middleware/rate-limit.js';
import {trustedWebhook} from '../middleware/yookassa-webhook-security.js';
export const webhookPath='/api/payments/yookassa/webhook';
export function attachYooKassaWebhook(app,{cfg,receive,trustProxy}){
 app.post(webhookPath,
  (req,res,next)=>trustedWebhook(req,trustProxy)?next():res.sendStatus(403),
  createApiRateLimiter({identifier:'yookassa-webhook',limit:cfg.rateLimit,windowMs:cfg.rateWindow,keyGenerator:()=> 'yookassa'}),
  (req,res,next)=>req.is('application/json')&&(!req.get('content-encoding')||req.get('content-encoding')==='identity')?next():res.sendStatus(415),
  express.json({limit:cfg.bodyLimit,strict:true,inflate:false}),
  async(req,res,next)=>{
   try{await receive(req.body);return res.set('Cache-Control','no-store').status(200).end();}
   catch(error){if(error?.status===400)return next(error);return res.set('Cache-Control','no-store').sendStatus(503);}
  });
}
