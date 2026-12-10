import {reject} from '../services/auth.service.js';
import {assetKey} from '../config/media.js';
import {mediaStorage} from '../lib/media-storage.js';
import {publicImagePath} from '../services/catalog.service.js';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
export async function sendFittingPhoto(res,row,assetId,env){
 const link=row.media.find(m=>m.assetId===assetId),asset=link?.asset;
 if(!asset||asset.state!=='READY'||asset.checksum!==link.checksum)reject(404);
 res.set('Cache-Control','private, no-store');
 if(asset.storageKind==='UPLOAD'){
  if(asset.objectKey!==assetKey(asset.id)||asset.mimeType!=='image/webp')reject(404);
  let file;try{file=await mediaStorage(env).file(asset.id,'thumb');}catch{reject(404);}
  return res.type('image/webp').sendFile(file,{cacheControl:false});
 }
 const image=publicImagePath({...asset,access:'PUBLIC'});if(!image)reject(404);
 let bytes;try{bytes=await readFile(path.join(fileURLToPath(new URL('../',import.meta.url)),image));}catch{reject(404);}
 if(createHash('sha256').update(bytes).digest('hex')!==link.checksum)reject(404);
 return res.type(asset.mimeType).send(bytes);
}
