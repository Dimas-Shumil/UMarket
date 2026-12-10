import { candidateWhere,transferScope } from './transfer-read.service.js';
import { transferSelection } from './transfer-policy.js';
import { activeReservation } from './reservation-policy.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { assetKey, limits, variants } from '../config/media.js';
import { mediaStorage } from '../lib/media-storage.js';
import { inspectInput } from '../lib/image.js';
import { convertImage } from '../lib/media-processing.js';
import { inventoryTransaction, ownerTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { conflict, same } from './admin-catalog-policy.js';
import { itemScope, requireItemAction, requiredItemPhotos } from './item-policy.js';
import { publicImagePath, publicStock, publishedProduct } from './catalog.service.js';
const deadline=ms=>new Date(Date.now()+ms);
const scope=(kind,id)=>`${kind}:${id}`;
const configuration=kind=>kind==='product'?{model:'product',links:'productMedia',fk:'productId',type:'Product'}:kind==='item'?{model:'item',links:'itemMedia',fk:'itemId',type:'Item'}:null;
const linksEmpty={orderMedia:{none:{}},fittingMedia:{none:{}},saleMedia:{none:{}},orderDocuments:{none:{}},saleDocuments:{none:{}},productMediaLinks:{none:{}},itemMediaLinks:{none:{}},branchMediaLinks:{none:{}},itemDocumentLinks:{none:{}}};
const audit=(tx,actorId,objectType,objectId,action,requestId,changes,branchId)=>tx.auditEvent.create({data:{actorId,objectType,objectId,action,requestId,changes,branchId}});
const isPhoto=a=>a.storageKind==='UPLOAD'?a.mimeType==='image/webp':!!publicImagePath({...a,access:'PUBLIC'});
const mediaDto=(link,kind,id)=>({assetId:link.asset.id,altText:link.altText??link.caption??'',url:link.asset.storageKind==='UPLOAD'?`/api/admin/${kind==='product'?'products':'items'}/${id}/media/preview/${link.asset.id}/thumb.webp`:publicImagePath({...link.asset,access:'PUBLIC'}),position:link.position});
async function selected(tx, actor, kind, id, write = false) {
  const config = configuration(kind);
  if (!config) reject(400);
  const item = kind === 'item';
  if (write && item) await tx.$queryRaw`SELECT id FROM "Item" WHERE id = ${id}::uuid FOR UPDATE`;
  const row = await tx[config.model].findFirst({
    where: { id, ...(item && itemScope(actor)) },
    include: { media: { orderBy: [{ position: 'asc' }, { id: 'asc' }], include: { asset: true } },
      ...(item && { transfers:transferSelection, reservations: { where: activeReservation, select: { id: true }, take: 1 }, branch: { select: { active: true } }, product: { select: { status: true } } }) }
  });
  if (!row) reject(404);
  if (write && item) requireItemAction(row, actor, 'media');
  if (write && !item && row.status === 'ARCHIVED') conflict('Сначала восстановите карточку из архива.');
  return row;
}
const gallery=(row,kind,id)=>({version:row.version,media:row.media.filter(m=>isPhoto(m.asset)).map(m=>mediaDto(m,kind,id))});
export const publicAssetWhere=id=>({id,storageKind:'UPLOAD',state:'READY',access:'PUBLIC',mimeType:'image/webp',OR:[{productMediaLinks:{some:{product:{...publishedProduct,items:{some:{...publicStock,condition:'NEW'}}}}}},{itemMediaLinks:{some:{kind:'photo',item:{...publicStock,product:publishedProduct}}}}]});
export function createMediaService(db,env){
  const storage=mediaStorage(env);
  const transact = (session, kind, fn) => kind === 'item'
    ? inventoryTransaction(db, session, fn) : ownerTransaction(db, session, null, null, fn);
  async function get(session,kind,id){return transact(session,kind,async(tx,actor)=>gallery(await selected(tx,actor,kind,id),kind,id));}
  async function authorizeUpload(session,kind,id){return transact(session,kind,async(tx,actor)=>{await selected(tx,actor,kind,id,true);if(await tx.asset.count({where:{createdById:actor.id,state:{in:['STAGED','UPLOADING']}}})>=limits.staged)reject(429);});}
  async function upload(session,kind,id,input,operationId,temp,requestId){
    const {checksum}=await inspectInput(input);
    const reservation=await transact(session,kind,async(tx,actor)=>{
      await selected(tx,actor,kind,id,true);
      const existing=await tx.asset.findUnique({where:{uploadOperationId:operationId}});
      if(existing){if(existing.createdById!==actor.id||existing.uploadScope!==scope(kind,id)||existing.inputChecksum!==checksum||!['STAGED','READY'].includes(existing.state)||(existing.state==='STAGED'&&existing.expiresAt<=new Date()))conflict('Повторная загрузка конфликтует с предыдущей.');return {existing:true,asset:existing};}
      if(await tx.auditEvent.findFirst({where:{actorId:actor.id,objectType:configuration(kind).type,objectId:id,action:'MEDIA_UPLOADED',changes:{path:['operationId'],equals:operationId}}}))conflict('Эта загрузка уже была удалена. Выберите файл заново.');
      if(await tx.asset.count({where:{createdById:actor.id,state:{in:['STAGED','UPLOADING']}}})>=limits.staged)reject(429);
      const assetId=randomUUID();const asset=await tx.asset.create({data:{id:assetId,objectKey:assetKey(assetId),mimeType:'image/webp',sizeBytes:1n,checksum,storageKind:'UPLOAD',state:'UPLOADING',expiresAt:deadline(limits.ttl),createdById:actor.id,uploadOperationId:operationId,uploadScope:scope(kind,id),inputChecksum:checksum}});return {asset};
    });
    const asset=reservation.asset;
    if(!reservation.existing){
      try{
        const output=path.join(temp,'processed'), info=await convertImage(input,output);
        const meta=Object.fromEntries(Object.entries(info).map(([v,data])=>[v,{...data,key:assetKey(asset.id,v)}]));
        await storage.commit(asset.id,output);
        await transact(session,kind,async(tx,actor)=>{
          const target = await selected(tx,actor,kind,id,true);
          const result=await tx.asset.updateMany({where:{id:asset.id,state:'UPLOADING',createdById:actor.id},data:{state:'STAGED',expiresAt:deadline(limits.ttl),width:info.large.width,height:info.large.height,sizeBytes:BigInt(info.large.sizeBytes),checksum:info.large.checksum,variants:meta}});
          if(result.count!==1)conflict('Загрузка больше недоступна.');
          await audit(tx,actor.id,configuration(kind).type,id,'MEDIA_UPLOADED',requestId,{assetId:asset.id,operationId},target.branchId);
        });
      }catch(error){
        // Never delete files if the final transaction actually committed but acknowledgement was lost.
        try{await db.asset.updateMany({where:{id:asset.id,state:'UPLOADING'},data:{state:'DELETING',expiresAt:new Date()}});}catch{/* cleanup recovers expired reservations */}
        throw error;
      }
    }
    return mediaDto({asset,position:0},kind,id);
  }
  async function save(session,kind,id,input,requestId){
    const c=configuration(kind);if(!c)reject(400);
    return transact(session,kind,async(tx,actor)=>{
      if (kind === 'item') await tx.$queryRaw`SELECT id FROM "Item" WHERE id = ${id}::uuid FOR UPDATE`;
      const row=await selected(tx,actor,kind,id), action=kind.toUpperCase()+'_MEDIA_UPDATED';
      const previous=await tx.auditEvent.findFirst({where:{objectType:c.type,objectId:id,action,actorId:actor.id,changes:{path:['operationId'],equals:input.operationId}}});
      if(previous){if(!same(previous.changes.input,input))conflict('Идентификатор сохранения уже использован.');return previous.changes.result;}
      if (kind === 'product' && row.status === 'ARCHIVED') conflict('Сначала восстановите карточку из архива.');
      if (kind === 'item') requireItemAction(row, actor, 'media');
      if(row.version!==input.version)conflict('Карточка изменена в другой вкладке. Загрузите актуальную версию.');
      if(input.media.length>limits.gallery||new Set(input.media.map(x=>x.assetId)).size!==input.media.length)reject(400);
      const before=row.media.filter(m=>isPhoto(m.asset)), old=new Map(before.map(m=>[m.assetId,m])), other=row.media.filter(m=>!isPhoto(m.asset));
      const chosen=[];
      for(const entry of input.media){
        let asset=old.get(entry.assetId)?.asset;
        if(!asset){asset=await tx.asset.findUnique({where:{id:entry.assetId}});if(!asset||asset.storageKind!=='UPLOAD'||asset.state!=='STAGED'||asset.createdById!==actor.id||asset.uploadScope!==scope(kind,id)||!asset.expiresAt||asset.expiresAt<=new Date())reject(409);}
        if(!isPhoto(asset)||!['READY','STAGED'].includes(asset.state))reject(409);
        if(asset.storageKind==='UPLOAD'){for(const v of Object.keys(variants))await storage.file(asset.id,v).catch(()=>conflict('Файл недоступен. Загрузите фотографию заново.'));}
        chosen.push({entry,asset,old:old.get(entry.assetId)});
      }
      if (kind === 'item' && row.condition === 'USED' && row.status === 'AT_BRANCH') {
        const minimum = row.receivedAt ? requiredItemPhotos(row) : 1;
        const eligible = chosen.filter(({ entry, asset, old }) => (!old || old.kind === 'photo') &&
          publicImagePath({ ...asset, state: 'READY', access: 'PUBLIC' })).length;
        if (eligible < minimum) conflict('Для изменения галереи сначала отправьте экземпляр на проверку или добавьте фотографии.');
      }
      const changed=await tx[c.model].updateMany({where:{id,version:input.version},data:{version:{increment:1}}});if(changed.count!==1)reject(409);
      // Delete/reinsert only photo links; preserve other kinds and their identifiers.
      await tx[c.links].deleteMany({where:{[c.fk]:id,id:{in:before.map(m=>m.id)}}});
      // Move remaining records to positions above every existing position before assigning final positions.
      const high=Math.max(0,...row.media.map(m=>m.position))+other.length+limits.gallery+1;
      for(const [i,m] of other.entries())await tx[c.links].update({where:{id:m.id},data:{position:high+i}});
      for(const [position,{entry,asset,old:prior}] of chosen.entries()){
        if(asset.state==='STAGED')await tx.asset.update({where:{id:asset.id},data:{state:'READY',access:'PUBLIC',expiresAt:null}});
        await tx[c.links].create({data:{...(prior&&{id:prior.id}),[c.fk]:id,assetId:asset.id,position,kind:prior?.kind??'photo',caption:prior?.caption??null,altText:entry.altText}});
      }
      for(const [i,m] of other.entries())await tx[c.links].update({where:{id:m.id},data:{position:chosen.length+i}});
      const removed=before.filter(m=>!input.media.some(x=>x.assetId===m.assetId)).map(m=>m.assetId);
      if(removed.length)await tx.asset.updateMany({where:{id:{in:removed},storageKind:'UPLOAD',state:'READY',...linksEmpty},data:{state:'DELETING',access:'PRIVATE',expiresAt:new Date()}});
      const result=gallery(await selected(tx,actor,kind,id),kind,id);
      await audit(tx,actor.id,c.type,id,action,requestId,{operationId:input.operationId,input,before:before.map(m=>({assetId:m.assetId,position:m.position,altText:m.altText??m.caption??''})),after:input.media,result},row.branchId);return result;
    });
  }
  async function cancel(session,kind,id,assetId,requestId){return transact(session,kind,async(tx,actor)=>{
    const row=await selected(tx,actor,kind,id);const a=await tx.asset.findUnique({where:{id:assetId}});if(!a)return;if(a.createdById!==actor.id||a.uploadScope!==scope(kind,id))reject(404);
    if(a.state==='DELETING')return;if(a.state!=='STAGED')reject(409);
    await tx.asset.updateMany({where:{id:assetId,state:'STAGED',...linksEmpty},data:{state:'DELETING',expiresAt:new Date()}});
    await audit(tx,actor.id,configuration(kind).type,id,'MEDIA_UPLOAD_CANCELLED',requestId,{assetId},row.branchId);
  });}
  async function preview(session,kind,id,assetId,variant){return transact(session,kind,async(tx,actor)=>{
    const row=await selected(tx,actor,kind,id);const a=await tx.asset.findUnique({where:{id:assetId}});
    if(!a||a.storageKind!=='UPLOAD'||!((a.state==='READY'&&row.media.some(m=>m.assetId===assetId))||(a.state==='STAGED'&&a.createdById===actor.id&&a.uploadScope===scope(kind,id)&&a.expiresAt>new Date())))reject(404);
    return storage.file(assetId,variant).catch(()=>reject(404));
  });}
  async function publicFile(id,variant){const a=await db.asset.findFirst({where:publicAssetWhere(id)});if(!a||a.objectKey!==assetKey(id))reject(404);return storage.file(id,variant).catch(()=>reject(404));}
  async function tradePhoto(session,id,assetId,variant){return inventoryTransaction(db,session,async(tx,actor)=>{
    const item=await tx.item.findFirst({where:{id,...itemScope(actor)},select:{id:true,condition:true,productId:true}});
    if(!item)reject(404);
    const a=await tx.asset.findFirst({where:{id:assetId,storageKind:'UPLOAD',state:'READY',mimeType:'image/webp',OR:[{itemMediaLinks:{some:{itemId:id,kind:'photo'}}},...(item.condition==='NEW'?[{productMediaLinks:{some:{productId:item.productId,kind:'photo'}}}]:[])]}});
    if(!a||a.objectKey!==assetKey(assetId))reject(404);
    return storage.file(assetId,variant).catch(()=>reject(404));
  });}
  async function transferPhoto(session,kind,id,assetId,variant){return inventoryTransaction(db,session,async(tx,actor)=>{
    let item;
    if(kind==='transfer'){
      const t=await tx.transfer.findFirst({where:{id,...transferScope(actor)},select:{item:{select:{id:true,condition:true,productId:true}}}});item=t?.item;
    }else item=await tx.item.findFirst({where:{id,...await candidateWhere(tx,actor)},select:{id:true,condition:true,productId:true}});
    if(!item)reject(404);
    const a=await tx.asset.findFirst({where:{id:assetId,storageKind:'UPLOAD',state:'READY',mimeType:'image/webp',OR:[{itemMediaLinks:{some:{itemId:item.id,kind:'photo'}}},...(item.condition==='NEW'?[{productMediaLinks:{some:{productId:item.productId,kind:'photo'}}}]:[])]}});
    if(!a||a.objectKey!==assetKey(assetId))reject(404);return storage.file(assetId,variant).catch(()=>reject(404));
  });}
  return {storage,get,authorizeUpload,upload,save,cancel,preview,publicFile,tradePhoto,transferPhoto};
}
