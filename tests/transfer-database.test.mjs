import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../app.js';
import { adminRoutes } from '../routes/admin.routes.js';
import { issueSession } from '../services/account-session.service.js';
import { readFile,readdir } from 'node:fs/promises';
import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { createDatabaseConfig } from '../config/database.js';
import { loadEnv } from '../config/env.js';
import { security } from '../config/auth.js';
import { createTransferInTransaction,changeTransferInTransaction } from '../services/transfer.service.js';
import { reserveInTransaction,cancelInTransaction,expireReservation } from '../services/reservation.service.js';
import { publicStock } from '../services/catalog.service.js';
import { sellInTransaction } from '../services/offline-sale.service.js';
import { listTransfers,transferDetail } from '../services/transfer-read.service.js';

test('07.3: isolated PostgreSQL transfer lifecycle, races, holds and SQL guards',async t=>{
 assert.equal(process.env.NODE_ENV,'test');const env=loadEnv();const schema='transfer73_'+randomUUID().replaceAll('-','');
 const sql=new pg.Client({connectionString:env.DATABASE_URL});await sql.connect();let db,db2,created=false;
 t.after(async()=>{try{await db?.$disconnect();await db2?.$disconnect();if(created){await sql.query('ROLLBACK');await sql.query('DROP SCHEMA '+schema+' CASCADE');}}finally{await sql.end();}});
 await sql.query('CREATE SCHEMA '+schema);created=true;await sql.query('SET search_path TO '+schema);
 const dir=new URL('../prisma/migrations/',import.meta.url);for(const n of (await readdir(dir,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name).sort())await sql.query(await readFile(new URL(n+'/migration.sql',dir),'utf8'));
 const connect=()=>new PrismaClient({adapter:new PrismaPg(createDatabaseConfig(env,schema),{schema})});db=connect();db2=connect();
 const [a,b,c]=await db.branch.findMany({where:{active:true},orderBy:{code:'asc'},take:3});assert.ok(c);
 async function actor(role,branch){const email=randomUUID()+'@transfer.test';return (await db.user.create({data:{email,emailKey:email,passwordHash:'test',status:'ACTIVE',employee:{create:{role,assignments:{create:branch?[{branchId:branch.id}]:[]}}}},include:{employee:true}})).employee;}
 const owner=await actor('OWNER'),manager=await actor('MANAGER',a),sender=await actor('STAFF',a),receiver=await actor('STAFF',b),other=await actor('MANAGER',c);
 const model=await db.product.create({data:{slug:'transfer-test',name:'Кольцо',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const item=()=>db.item.create({data:{sku:randomUUID().toUpperCase(),productId:model.id,branchId:a.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 const tx=(client,fn)=>client.$transaction(fn,{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000});
 const settings=await db.reservationSettings.findUniqueOrThrow({where:{id:1}});
 const input=(i,purpose='STOCK')=>({itemId:i.id,version:i.version,destinationBranchId:b.id,purpose,reason:'Проверка',expectedArrivalAt:new Date(Date.now()+3600000).toISOString(),operationId:randomUUID()});
 const create=(i,who=manager,client=db)=>tx(client,x=>createTransferInTransaction(x,who,i));
 const command=(r,cmd,who=manager,extra={},client=db)=>tx(client,x=>changeTransferInTransaction(x,who,r.id,cmd,{version:r.version,operationId:randomUUID(),...extra}));
 const step=async(r,cmd,who,extra={})=>{const o=await command(r,cmd,who,extra);assert.equal(o.status,200,JSON.stringify(o));return o.result;};
 const received=i=>({damaged:false,sku:i.sku,uin:i.uin??null});
 const stock=i=>db.item.findUniqueOrThrow({where:{id:i.id}});
 const available=i=>db.item.count({where:{id:i.id,...publicStock}});
 const crypt=security('cd'.repeat(32));
 const reserve=(i,purpose='FITTING',client=db)=>tx(client,x=>reserveInTransaction(x,manager,{itemId:i.id,purpose,customerName:'Тест',customerPhone:'+79990000001',operationId:randomUUID()},undefined,crypt));
 const first=await item(),body=input(first);
 const [one,two]=await Promise.all([create(body),create({...body,operationId:randomUUID()},manager,db2)]);assert.deepEqual([one.status,two.status].sort(),[201,409]);let r=(one.status===201?one:two).result;
 assert.equal(await available(first),0);assert.equal((await stock(first)).branchId,a.id);assert.equal((await reserve(first)).status,409);
 await assert.rejects(db.reservation.create({data:{itemId:first.id,branchId:a.id,createdById:manager.id,purpose:'FITTING',paymentState:'NOT_STARTED',expiresAt:new Date(Date.now()+3600000)}}));
 await assert.rejects(db.item.update({where:{id:first.id},data:{branchId:b.id}}));
 await assert.rejects(db.item.update({where:{id:first.id},data:{priceKopecks:999n}}));
 await assert.rejects(db.branch.update({where:{id:b.id},data:{active:false}}));
 assert.equal((await listTransfers(db,receiver,{page:1,limit:10})).total,1);
 await assert.rejects(transferDetail(db,other,r.id),{status:404});
 await assert.rejects(command(r,'confirm',receiver),{status:403});await assert.rejects(command(r,'confirm',sender),{status:403});
 r=await step(r,'confirm',manager);await assert.rejects(command(r,'dispatch',receiver),{status:403});r=await step(r,'dispatch',sender);
 assert.equal((await stock(first)).status,'IN_TRANSIT');await assert.rejects(command(r,'receive',sender,received(first)),{status:403});
 assert.equal((await command(r,'receive',receiver,{...received(first),sku:'WRONG'})).status,409);
 const receipt={...received(first),operationId:randomUUID()};const old=r;
 const [accept,repeat]=await Promise.all([command(r,'receive',receiver,receipt),command(r,'receive',receiver,receipt,db2)]);assert.equal(accept.status,200);assert.deepEqual(accept,repeat);r=accept.result;
 assert.equal((await stock(first)).branchId,b.id);assert.equal(await available(first),1);assert.equal((await command(old,'receive',receiver,received(first))).status,409);
 await assert.rejects(db.transfer.delete({where:{id:r.id}}));
 // Actual same reservation identity, fixed price, and a fresh post-arrival window.
 const held=await item(),h=await reserve(held);assert.equal(h.status,201);const before=await db.reservation.findUniqueOrThrow({where:{id:h.result.id}});
 const heldInput=input(await stock(held),'FITTING');await assert.rejects(create(heldInput,receiver),{status:403});
 let tr=(await create(heldInput)).result;assert.ok(tr.id);assert.equal(tr.reservationId,before.id);
 assert.equal((await expireReservation(db,before.id)).result.status,'ACTIVE');
 const extended=await db.reservation.findUniqueOrThrow({where:{id:before.id}});
 await assert.rejects(db.reservation.update({where:{id:before.id},data:{status:'EXPIRED',releasedAt:new Date(+extended.expiresAt+1)}}));
 tr=await step(tr,'confirm',manager);tr=await step(tr,'dispatch',sender);
 await db.reservation.update({where:{id:before.id},data:{paymentState:'PENDING'}});
 tr=await step(tr,'receive',receiver,received(held));const after=await db.reservation.findUniqueOrThrow({where:{id:before.id}});
 assert.equal(after.branchId,b.id);assert.equal(after.status,'ACTIVE');assert.equal(after.paymentState,'PENDING');assert.equal(after.codeDigest,before.codeDigest);assert.equal(after.reservedPriceKopecks,before.reservedPriceKopecks);assert.equal(after.customerPhone,before.customerPhone);assert.equal(after.extensionCount,before.extensionCount);
 assert.ok(+after.expiresAt>=+new Date(tr.receivedAt)+settings.transferArrivalHours*3600000);assert.equal(await available(held),0);
 // Pending payment blocks dispatch, but cancellation of the logistics operation alone does not release the hold.
 const payItem=await item(),pay=await reserve(payItem);let pt=(await create(input(await stock(payItem),'FITTING'))).result;pt=await step(pt,'confirm',manager);
 await db.reservation.update({where:{id:pay.result.id},data:{paymentState:'UNKNOWN'}});
 assert.equal((await command(pt,'dispatch',sender)).status,409);assert.equal((await tx(db,z=>cancelInTransaction(z,manager,{reservationId:pay.result.id,operationId:randomUUID()}))).status,409);
 pt=await step(pt,'cancel',manager,{reason:'Отложено'});assert.equal((await db.reservation.findUniqueOrThrow({where:{id:pay.result.id}})).status,'ACTIVE');assert.equal(await available(payItem),0);
 // Safe cancellation in transit closes the customer hold, never the physical transfer.
 const flight=await item(),hf=await reserve(flight);let ft=(await create(input(await stock(flight),'FITTING'))).result;ft=await step(ft,'confirm',manager);ft=await step(ft,'dispatch',sender);
 assert.equal((await tx(db,z=>cancelInTransaction(z,manager,{reservationId:hf.result.id,operationId:randomUUID()}))).status,200);
 assert.equal(await available(flight),0);assert.equal((await stock(flight)).status,'IN_TRANSIT');ft=await step(ft,'receive',receiver,received(flight));assert.equal(await available(flight),1);
 // Safe cancellation before dispatch closes linked transfer, not by deleting it.
 const x=await item(),hx=await reserve(x);let cx=(await create(input(await stock(x),'FITTING'))).result;
 await tx(db,z=>cancelInTransaction(z,manager,{reservationId:hx.result.id,operationId:randomUUID()}));assert.equal((await db.transfer.findUniqueOrThrow({where:{id:cx.id}})).status,'CANCELLED');assert.equal(await available(x),1);
 // Return requires physical receipt; damaged stock is not offered for sale.
 const y=await item();let cy=(await create(input(y))).result;cy=await step(cy,'confirm',manager);cy=await step(cy,'dispatch',sender);
 cy=await step(cy,'return',manager,{reason:'Возврат',expectedArrivalAt:new Date(Date.now()+3600000).toISOString()});assert.equal(await available(y),0);
 cy=await step(cy,'receive-return',sender,{...received(y),damaged:true});assert.equal((await stock(y)).status,'INSPECTION');assert.equal((await stock(y)).branchId,a.id);assert.equal(await available(y),0);
 // Concurrent sale/transfer: both use Item first. A committed transfer excludes a sale.
 const z=await item(),zi=input(z),saleSettings=await db.salesSettings.findUniqueOrThrow({where:{id:1}});
 const si={itemId:z.id,operationId:randomUUID(),version:z.version,settingsVersion:saleSettings.version,expectedBaseKopecks:'10000',expectedCatalogKopecks:'10000',expectedTotalKopecks:'10000',discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH'};
 const results=await Promise.all([create(zi,owner),tx(db2,q=>sellInTransaction(q,owner,si))]);assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
 // Administrative API rejects unauthenticated/CSRF-invalid requests and enforces branch sides.
 const app=createApp({env:{...env,LOG_LEVEL:'silent'},probe:async()=>1,admin:adminRoutes(db,crypt,env)}),server=app.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const base='http://127.0.0.1:'+server.address().port+'/api/admin';
  const session=await issueSession(db,crypt,manager.userId,'ADMIN'),headers={cookie:'um_admin_session='+session.token,origin:env.APP_URL,'content-type':'application/json','x-csrf-token':crypt.digest('csrf',session.session.tokenDigest)};
  const apiItem=await item(),payload=input(apiItem);
  assert.equal((await fetch(base+'/transfers')).status,401);
  const {['x-csrf-token']:csrf,...noCsrf}=headers;
  assert.equal((await fetch(base+'/transfers',{method:'POST',headers:noCsrf,body:JSON.stringify(payload)})).status,403);
  const response=await fetch(base+'/transfers',{method:'POST',headers,body:JSON.stringify(payload)});assert.equal(response.status,201,await response.clone().text());const created=await response.json();
  assert.equal((await fetch(base+'/transfers/'+created.id,{headers})).status,200);
  const h=await fetch(base+'/transfers/'+created.id+'/history',{headers});assert.equal(h.status,200);assert.equal((await h.json()).total,1);
 }finally{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});}
 // Rollback restores both stock availability and operation journal.
 const rollback=await item(),ri=input(rollback);await assert.rejects(tx(db,async q=>{const o=await createTransferInTransaction(q,owner,ri);assert.equal(o.status,201);throw new Error('forced rollback');}),/forced rollback/);assert.equal(await available(rollback),1);assert.equal(await db.reservationOperation.count({where:{id:ri.operationId}}),0);
});
