import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { security } from '../config/auth.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { issueSession } from '../services/account-session.service.js';
import { createCatalog } from '../services/catalog.service.js';
import { createMediaService } from '../services/media.service.js';
import { cleanupMedia } from '../services/media-cleanup.service.js';
import { mediaStorage } from '../lib/media-storage.js';

test('06.5: isolated PostgreSQL + HTTP + Sharp lifecycle, permissions, conflicts and cleanup',async t=>{
  assert.equal(process.env.NODE_ENV,'test');
  const root=await mkdtemp(path.join(os.tmpdir(),'umarket-media-test-'));
  const env={...loadEnv(),UPLOADS_DIR:root,LOG_LEVEL:'silent'},schema='media65_'+randomUUID().replaceAll('-',''),client=new pg.Client({connectionString:env.DATABASE_URL});
  let db,server,connected=false,created=false;
  t.after(async()=>{try{if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await db?.$disconnect();if(created)await client.query('DROP SCHEMA '+schema+' CASCADE');if(connected)await client.end();}finally{await rm(root,{recursive:true,force:true});}});
  await client.connect();connected=true;await client.query('CREATE SCHEMA '+schema);created=true;await client.query('SET search_path TO '+schema);
  const migrations=new URL('../prisma/migrations/',import.meta.url);for(const dir of (await readdir(migrations,{withFileTypes:true})).filter(x=>x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name)))await client.query(await readFile(new URL(dir.name+'/migration.sql',migrations),'utf8'));
  db=new PrismaClient({adapter:new PrismaPg({connectionString:env.DATABASE_URL,options:'-c search_path='+schema},{schema})});
  const crypt=security('ab'.repeat(32));server=createApp({env,probe:async()=>1,rateLimitOptions:{limit:500},admin:adminRoutes(db,crypt,env),catalog:createCatalog(db)}).listen(0,'127.0.0.1');await once(server,'listening');const host='http://127.0.0.1:'+server.address().port;
  async function identity(role){const email=role.toLowerCase()+'@media.test';const user=await db.user.create({data:{email,emailKey:email,status:'ACTIVE',passwordHash:'test',employee:{create:{role}}}});const issued=await issueSession(db,crypt,user.id,'ADMIN');return {headers:{cookie:'um_admin_session='+issued.token,'x-csrf-token':crypt.digest('csrf',issued.session.tokenDigest),origin:env.APP_URL},session:issued.session};}
  const owner=await identity('OWNER'),manager=await identity('MANAGER'),staff=await identity('STAFF');
  const category=await db.category.findUniqueOrThrow({where:{slug:'rings'}}),branch=await db.branch.findFirstOrThrow({where:{active:true}});
  const product=await db.product.create({data:{slug:'media-ring',name:'Кольцо',categoryId:category.id,status:'DRAFT'}}),other=await db.product.create({data:{slug:'other-ring',name:'Другое кольцо',categoryId:category.id,status:'DRAFT'}});
  const fresh=await db.item.create({data:{productId:product.id,branchId:branch.id,sku:'TEST-065-NEW',condition:'NEW',status:'AT_BRANCH',priceKopecks:10000n}}),used=await db.item.create({data:{productId:product.id,branchId:branch.id,sku:'TEST-065-USED',condition:'USED',status:'AT_BRANCH',priceKopecks:20000n}});
  const base='/api/admin/products/'+product.id+'/media',foreign='/api/admin/products/'+other.id+'/media';
  const api=(url,method='GET',body,headers=owner.headers)=>fetch(host+url,{method,headers:{...headers,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  async function json(promise,status=200){const res=await promise;assert.equal(res.status,status,await res.clone().text());return res.json();}
  const source=await sharp({create:{width:800,height:400,channels:3,background:'#be9e72'}}).jpeg().toBuffer(),otherSource=await sharp({create:{width:60,height:40,channels:4,background:'#fff'}}).png().toBuffer();
  function upload(url=base,headers=owner.headers,bytes=source,op=randomUUID()){const form=new FormData();form.append('photo',new Blob([bytes],{type:'image/jpeg'}),'source.jpg');return fetch(host+url+'/uploads',{method:'POST',headers:{...headers,'x-upload-id':op},body:form});}
  for(const [h,status] of [[{},401],[manager.headers,403],[staff.headers,403],[{...owner.headers,'x-csrf-token':''},403],[{...owner.headers,origin:'https://foreign.invalid'},403]]){assert.equal((await upload(base,{origin:env.APP_URL,...h})).status,status);}
  assert.equal((await upload(base,owner.headers,Buffer.from('<svg></svg>'))).status,415);
  assert.equal((await upload(base,owner.headers,Buffer.from([255,216,255,1,2,3]))).status,422);
  const op=randomUUID(),a=await json(upload(base,owner.headers,source,op),201),b=await json(upload(base,owner.headers,otherSource),201);
  assert.equal((await json(upload(base,owner.headers,source,op),201)).assetId,a.assetId);
  assert.equal((await upload(base,owner.headers,otherSource,op)).status,409);
  const publicPath='/media/'+a.assetId+'/thumb.webp';assert.equal((await fetch(host+publicPath)).status,404);assert.equal((await fetch(host+a.url,{headers:owner.headers})).status,200);assert.equal((await fetch(host+a.url)).status,401);assert.equal((await fetch(host+foreign+'/preview/'+a.assetId+'/thumb.webp',{headers:owner.headers})).status,404);
  assert.equal((await json(api(base))).media.length,0);
  const initial={version:1,operationId:randomUUID(),media:[{assetId:b.assetId,altText:'Боковой вид'},{assetId:a.assetId,altText:'Главный ракурс'}]};
  assert.equal((await api(foreign,'PUT',initial)).status,409);
  assert.equal((await api(base,'PUT',{...initial,media:[initial.media[0],initial.media[0]]})).status,400);
  const saved=await json(api(base,'PUT',initial));assert.equal(saved.version,2);assert.deepEqual(saved.media.map(m=>m.assetId),[b.assetId,a.assetId]);assert.deepEqual(await json(api(base,'PUT',initial)),saved);
  assert.equal((await api(base,'PUT',{...initial,media:[]})).status,409);
  assert.equal((await fetch(host+publicPath)).status,404);
  await db.product.update({where:{id:product.id},data:{status:'PUBLISHED'}});
  assert.equal((await fetch(host+publicPath)).status,200);const catalog=await json(api('/api/catalog/media-ring?item='+fresh.sku));assert.equal(catalog.product.cardPhotos[0],'/media/'+b.assetId+'/thumb.webp');
  const usedCatalog=await json(api('/api/catalog/media-ring?item='+used.sku));assert.deepEqual(usedCatalog.product.photos,[]);
  // Reuse the internal Item service without exposing any Item edit route.
  const service=createMediaService(db,env),storage=mediaStorage(env),temp=await storage.temporary(),input=path.join(temp,'original.jpg');await sharp(source).jpeg().toFile(input);
  const itemAsset=await service.upload(owner.session,'item',used.id,input,randomUUID(),temp,'test-item');await rm(temp,{recursive:true,force:true});await service.save(owner.session,'item',used.id,{version:1,operationId:randomUUID(),media:[{assetId:itemAsset.assetId,altText:'Дефект'}]},'test-item');
  const usedWithPhoto=await json(api('/api/catalog/media-ring?item='+used.sku));assert.deepEqual(usedWithPhoto.product.photos,['/media/'+itemAsset.assetId+'/medium.webp']);
  assert.equal((await api('/api/admin/items/'+used.id+'/media','PUT',{version:2,operationId:randomUUID(),media:[]})).status,404);
  const race=await Promise.all([api(base,'PUT',{version:2,operationId:randomUUID(),media:[initial.media[1]]}),api(base,'PUT',{version:2,operationId:randomUUID(),media:[initial.media[0]]})]);assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const current=await json(api(base));assert.equal(current.version,3);assert.equal(current.media.length,1);
  const survivor=current.media[0].assetId,removed=survivor===a.assetId?b.assetId:a.assetId;assert.equal((await fetch(host+'/media/'+removed+'/thumb.webp')).status,404);
  const cancelled=await json(upload(),201);assert.equal((await api(base+'/uploads/'+cancelled.assetId,'DELETE')).status,204);
  const expired=await json(upload(),201);await db.asset.update({where:{id:expired.assetId},data:{expiresAt:new Date(0)}});
  const dry=await cleanupMedia(db,env,{dryRun:true});assert.ok(dry.candidates>=3);assert.ok(await db.asset.findUnique({where:{id:removed}}));const cleaned=await cleanupMedia(db,env);assert.equal(cleaned.failed,0);assert.equal(await db.asset.findUnique({where:{id:removed}}),null);assert.equal(await db.asset.findUnique({where:{id:cancelled.assetId}}),null);assert.equal(await db.asset.findUnique({where:{id:expired.assetId}}),null);assert.ok(await db.asset.findUnique({where:{id:survivor}}));assert.ok(await db.asset.findUnique({where:{id:itemAsset.assetId}}));
  await db.product.update({where:{id:product.id},data:{status:'ARCHIVED'}});assert.equal((await fetch(host+'/media/'+survivor+'/thumb.webp')).status,404);assert.equal((await upload()).status,409);
  assert.equal(await db.auditEvent.count({where:{objectId:product.id,action:'PRODUCT_MEDIA_UPDATED'}}),2);
});
