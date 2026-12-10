import {z} from 'zod';
import {rateLimit} from 'express-rate-limit';
import {reject} from '../services/auth.service.js';
import {accountOwner,addresses,changeAddress} from '../services/account-address.service.js';
import {accountOrder,accountFitting,accountConsultation,accountPurchase,accountDocument,listDocuments,listAccount,overview,purchaseDto,purchasePhotos} from '../services/account.service.js';
import {claimSale,claimCookie,requestOrderClaim,confirmOrderClaim} from '../services/account-claim.service.js';
import {guestCookie} from '../services/order-access.service.js';
import {parseOrder,uuid,orderResponse,orderLimit} from './checkout.routes.js';
import {mediaStorage} from '../lib/media-storage.js';
import {assetKey} from '../config/media.js';
import {publicImagePath} from '../services/catalog.service.js';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const text=n=>z.string().trim().min(1).max(n).refine(v=>!/[\u0000-\u001f\u007f]/.test(v));
const optional=n=>z.string().trim().max(n).refine(v=>!/[\u0000-\u001f\u007f]/.test(v)).transform(v=>v||null).optional();
const address=z.strictObject({recipient:text(160),label:optional(80),region:text(150),city:text(150),street:text(150),house:text(150),postal:z.string().regex(/^\d{6}$/),apartment:optional(80)});
const query=z.strictObject({page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(50).default(20),sort:z.enum(['newest','oldest']).default('newest'),status:z.enum(['all','active','completed','cancelled']).default('all'),category:z.string().regex(/^[a-z0-9-]{1,80}$/).optional()});
const number=text(80);
async function sendAsset(res,link,env,variant='thumb',download=false){
 const a=link?.asset;if(!a||a.state!=='READY'||a.checksum!==link.checksum)reject(404);
 res.set('Cache-Control','private, no-store');
 if(download)res.set('Content-Disposition','attachment');
 if(a.storageKind==='UPLOAD'){
  if(a.mimeType!=='image/webp'||a.objectKey!==assetKey(a.id))reject(404);
  let file;try{file=await mediaStorage(env).file(a.id,variant);}catch{reject(404);}
  let bytes;try{bytes=await readFile(file);}catch{reject(404);}
  const expected=variant==='large'?a.checksum:a.variants?.[variant]?.checksum;if(!expected||createHash('sha256').update(bytes).digest('hex')!==expected)reject(404);return res.type('image/webp').send(bytes);
 }
 const image=publicImagePath({...a,access:'PUBLIC'});if(!image)reject(404);
 let bytes;try{bytes=await readFile(path.join(fileURLToPath(new URL('../',import.meta.url)),image));}catch{reject(404);}
 if(createHash('sha256').update(bytes).digest('hex')!==link.checksum)reject(404);return res.type(a.mimeType).send(bytes);
}
export function attachAccount(api,db,security,env){
 const own=req=>accountOwner(db,req.session),id=req=>parseOrder(uuid,req.params.id),q=req=>parseOrder(query,req.query);
 const send=fn=>orderResponse(async(req,res)=>{res.set('Cache-Control','private, no-store');res.json(await fn(req,await own(req)));});
 api.get('/account/overview',send((req,c)=>overview(db,c,security)));
 for(const section of ['orders','fittings','consultations','collection'])api.get('/account/'+section,send((req,c)=>listAccount(db,c,section,q(req),security)));
 api.get('/account/orders/:id',send((req,c)=>accountOrder(db,c,id(req),security)));
 api.get('/account/fittings/:id',send((req,c)=>accountFitting(db,c,id(req),security)));
 api.get('/account/consultations/:id',send((req,c)=>accountConsultation(db,c,id(req))));
 api.get('/account/collection/:id',send(async(req,c)=>purchaseDto(await accountPurchase(db,c,id(req)))));
 api.get('/account/documents',send((req,c)=>listDocuments(db,c,q(req))));
 api.get('/account/addresses',send((req,c)=>addresses(db,c)));
 api.post('/account/addresses',send(req=>changeAddress(db,req.session,'create',null,parseOrder(address,req.body))));
 api.patch('/account/addresses/:id',send(req=>changeAddress(db,req.session,'edit',id(req),parseOrder(address,req.body))));
 api.delete('/account/addresses/:id',orderResponse(async(req,res)=>{await changeAddress(db,req.session,'delete',id(req));res.sendStatus(204);}));
 api.post('/account/addresses/:id/default',send(req=>changeAddress(db,req.session,'default',id(req))));
 const byAccount=rateLimit({windowMs:15*60000,limit:20,keyGenerator:req=>security.digest('account-claim-rate',req.session?.userId||'guest'),standardHeaders:'draft-8',legacyHeaders:false});
 api.post('/orders/:id/claim',orderLimit(30),byAccount,send(req=>claimCookie(db,req.session,id(req),guestCookie(req,id(req),env.NODE_ENV==='production'),security)));
 api.post('/orders/claim/request',orderLimit(30),byAccount,orderResponse(async(req,res)=>{await requestOrderClaim(db,req.session,parseOrder(z.strictObject({number}),req.body).number,security);res.sendStatus(202);}));
 api.post('/orders/claim/confirm',orderLimit(30),byAccount,send(req=>{const b=parseOrder(z.strictObject({number,secret:z.string().regex(/^[\w-]{43}$/)}),req.body);return confirmOrderClaim(db,req.session,b.number,b.secret,security);}));
 api.post('/account/collection/claim',orderLimit(30),byAccount,send(req=>claimSale(db,req.session,parseOrder(z.strictObject({code:z.string().trim().max(40).regex(/^[A-Za-z0-9\s-]+$/)}),req.body).code,security)));
 for(const [suffix,variant] of [['thumb','thumb'],['full','large']])api.get('/account/collection/:id/media/:assetId/'+suffix+'.webp',orderResponse(async(req,res)=>{const row=await accountPurchase(db,await own(req),id(req));await sendAsset(res,purchasePhotos(row).find(x=>x.assetId===parseOrder(uuid,req.params.assetId)),env,variant);}));
 api.get('/account/documents/:id/download',orderResponse(async(req,res)=>sendAsset(res,await accountDocument(db,await own(req),id(req)),env,'large',true)));
}
