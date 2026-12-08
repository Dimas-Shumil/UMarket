import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { limits } from '../config/media.js';
import { reject } from '../services/auth.service.js';
let active=0;
export async function receiveImage(req,res,storage,fn){
  if(!req.is('multipart/form-data'))reject(415);
  const length=req.get('content-length');
  if(!length||!/^\d+$/.test(length)||Number(length)<=0)reject(400);
  if(Number(length)>limits.bytes+65536)reject(413);
  if(active>=limits.parallel)reject(429);
  active++;let temp;
  try{
    temp=await storage.temporary();
    const {default:multer}=await import('multer');
    const parser=multer({storage:multer.diskStorage({destination:(_r,_f,cb)=>cb(null,temp),filename:(_r,_f,cb)=>cb(null,randomUUID())}),limits:{fileSize:limits.bytes,files:1,fields:0,parts:2,fieldNameSize:32,headerPairs:32}}).single('photo');
    await new Promise((resolve,rejectPromise)=>parser(req,res,error=>error?rejectPromise(Object.assign(error,{status:error.code==='LIMIT_FILE_SIZE'?413:400})):resolve()));
    if(!req.file||req.aborted||res.destroyed)reject(400);
    return await fn(req.file.path,temp);
  }finally{try{if(temp)await rm(temp,{recursive:true,force:true});}finally{active--;}}
}
