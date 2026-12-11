import path from 'node:path';
import { rm, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { assetKey,variants } from '../../config/media.js';
import { digest } from '../../lib/image.js';
import { fixtureId } from './definitions.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
export async function verifyAsset(storage,asset){
  if(asset.storageKind!=='UPLOAD'||asset.state!=='READY'||asset.access!=='PUBLIC'||asset.mimeType!=='image/webp'||asset.objectKey!==assetKey(asset.id)||!asset.variants)throw new Error('ACCEPTANCE_FIXTURES: неверный QA asset.');
  for(const variant of Object.keys(variants)){const file=await storage.file(asset.id,variant),meta=asset.variants[variant],bytes=await readFile(file);if(!meta||meta.key!==assetKey(asset.id,variant)||meta.checksum!==digest(bytes)||meta.sizeBytes!==bytes.length||(variant==='large'&&(asset.checksum!==meta.checksum||asset.sizeBytes!==BigInt(bytes.length))))throw new Error('ACCEPTANCE_FIXTURES: повреждены QA медиафайлы.');}
}
async function inputImage(item,index,document,file){
  const label=document?'QA TEST DOCUMENT - NOT A CERTIFICATE':`QA ${item.alias} / VIEW ${index+1}`;
  const overlay=Buffer.from(`<svg width="800" height="100"><rect width="800" height="100" fill="#273321"/><text x="400" y="60" text-anchor="middle" fill="white" font-family="sans-serif" font-size="25">${label}</text></svg>`);
  const photo=document?sharp({create:{width:800,height:800,channels:3,background:'#f2eee3'}}):sharp(path.join(root,'site','images','categories',item.category+'.webp')).resize(800,800,{fit:'contain',background:'#eee9df'});
  await photo.composite([{input:overlay,gravity:'south'}]).png().toFile(file);
}
export async function attachFixtureMedia(db,media,session,actorId,runId,item,row,guard){
  const photos=[];
  for(let i=0;i<item.photos+Number(item.document);i++){
    await guard();
    const document=i===item.photos,op=fixtureId(runId,`${item.alias}:media:${i}`),temp=await media.storage.temporary();
    try{
      const input=path.join(temp,'input.png');await inputImage(item,i,document,input);
      const uploaded=await media.upload(session,'item',item.id,input,op,temp,`qa:${runId}`);
      if(!document){photos.push({assetId:uploaded.assetId,altText:`QA ${item.alias} — вид ${i+1}`});continue;}
      // Documents have no current admin upload endpoint. Use the same validated staged asset,
      // then atomically link a separately labelled synthetic document (not a public photo).
      await guard();
      await db.$transaction(async tx=>{
        const changed=await tx.asset.updateMany({where:{id:uploaded.assetId,state:'STAGED',createdById:actorId,uploadScope:`item:${item.id}`},data:{state:'READY',access:'PUBLIC',expiresAt:null}});
        if(changed.count!==1)throw new Error('ACCEPTANCE_FIXTURES: не удалось связать тестовый документ.');
        await tx.itemDocument.create({data:{itemId:item.id,assetId:uploaded.assetId,kind:'qa-description',caption:'ТЕСТОВЫЙ ДОКУМЕНТ — НЕ ЯВЛЯЕТСЯ СЕРТИФИКАТОМ',position:0}});
      });
    }finally{await rm(temp,{recursive:true,force:true});}
  }
  await guard();
  await media.save(session,'item',item.id,{version:row.version,operationId:fixtureId(runId,item.alias+':gallery'),media:photos},`qa:${runId}`);
}
