import { open, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { limits, variants } from '../config/media.js';
export function signature(b){if(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255)return 'jpeg';if(b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';return null;}
export const digest = b=>createHash('sha256').update(b).digest('hex');
export async function inspectInput(file){const handle=await open(file,'r');try{const stat=await handle.stat();if(!stat.size||stat.size>limits.bytes)throw Object.assign(new Error('Invalid file size'),{status:413});const b=Buffer.alloc(12);const {bytesRead}=await handle.read(b,0,12,0);const format=signature(b.subarray(0,bytesRead));if(!format)throw Object.assign(new Error('Unsupported image'),{status:415});return {format,checksum:digest(await readFile(file))};}finally{await handle.close();}}
export async function processImage(input,output){
  const {format}=await inspectInput(input);
  const {default:sharp}=await import('sharp');
  sharp.cache(false);sharp.concurrency(1);
  sharp.block({operation:['VipsForeignLoad']});
  sharp.unblock({operation:['VipsForeignLoadJpeg','VipsForeignLoadPng','VipsForeignLoadWebp']});
  const options={limitInputPixels:limits.pixels,failOn:'warning',pages:1};
  const meta=await sharp(input,options).metadata();
  if(meta.format!==format||!meta.width||!meta.height||meta.width>limits.side||meta.height>limits.side||meta.width*meta.height>limits.pixels||(meta.pages??1)>1)throw new Error('Invalid or animated image');
  await mkdir(output,{mode:0o700});const result={};
  for(const [name,{size,quality}] of Object.entries(variants)){
    const file=path.join(output,name+'.webp');
    const info=await sharp(input,options).autoOrient().resize({width:size,height:size,fit:'inside',withoutEnlargement:true}).toColourspace('srgb').webp({quality,effort:4,alphaQuality:100}).timeout({seconds:20}).toFile(file);
    result[name]={width:info.width,height:info.height,sizeBytes:info.size,checksum:digest(await readFile(file))};
  }return result;
}
