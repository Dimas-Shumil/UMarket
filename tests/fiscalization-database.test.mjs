import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {createOrder,cancelOrder,decideDelivery,changeOrderDeliveryAddress} from '../services/order.service.js';
import {adminOrderOperation} from '../services/admin-order.service.js';
import {createFiscalOperation} from '../services/fiscalization/fiscalization.service.js';
import {createFiscalWorker} from '../services/fiscalization/fiscal-sync-worker.js';
import {claimFiscal,beginFiscal,finishFiscal} from '../services/fiscalization/fiscal-sync-queue.js';
import {fiscalConfig} from '../config/fiscalization.js';
import {guestSecret} from '../services/order-access.service.js';
import {createPaymentAttempt,submitFakePayment,recoverFakePayment,createAdminPaymentAttempt} from '../services/payment.service.js';

test('09.4A isolated PostgreSQL: durable mock receipts, fencing and protected payment',async t=>{
 const {sql,env,db,db2}=await isolatedQaDatabase(t,{beforeMigration:'20261218090400_fiscalization'}),crypt=security('ab'.repeat(32));
 const qa={...env,COMMERCE_MODE:'qa',PAYMENT_MODE:'fake',ORDERS_ENABLED:true,FITTINGS_ENABLED:true,CONSULTATIONS_ENABLED:true,APP_URL:'http://127.0.0.1:3000',HOST:'127.0.0.1'};
 const [a,b]=await db.branch.findMany({where:{active:true},orderBy:{code:'asc'},take:2});
 const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'QA'}}),content='QA only';
 const consent=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content,contentHash:createHash('sha256').update(content).digest('hex'),status:'PUBLISHED',publishedAt:new Date()}});
 const model=await db.product.create({data:{name:'QA ring',slug:'qa-91',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const asset=await db.asset.create({data:{objectKey:'site/images/qa-91.webp',mimeType:'image/webp',sizeBytes:12n,checksum:'qa-91',access:'PUBLIC'}});
 await db.productMedia.create({data:{productId:model.id,assetId:asset.id,kind:'photo'}});
 const item=(branch=a)=>db.item.create({data:{sku:randomUUID().toUpperCase(),productId:model.id,branchId:branch.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 const owner=await db.user.create({data:{email:'owner@example.test',emailKey:'owner@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'OWNER'}}}});
 const ownerSession=(await issueSession(db,crypt,owner.id,'ADMIN')).session;
 const fresh=id=>db.order.findUniqueOrThrow({where:{id}});
 const action=async(row,kind,data={})=>adminOrderOperation(db,ownerSession,row.id,kind,{operationId:randomUUID(),version:(await fresh(row.id)).version,...data},'qa91',crypt);
 async function fixture({shipping=false,userId=null,method='SBP',prepare=true}={}){
  const stock=await item(),issued=await issueSession(db,crypt,userId),session=issued.session;
  const list=await db.shoppingList.create({data:userId?{customerId:(await db.customerProfile.findUniqueOrThrow({where:{userId}})).id}:{guestSessionId:session.id}});
  const line=await db.cartLine.create({data:{listId:list.id,itemId:stock.id}});
  const input={lineIds:[line.id],fulfillmentMethod:shipping?'SHIPPING':'PICKUP',...(!shipping&&{pickupBranch:a.publicSlug})};
  const quote=await checkoutQuote(db,session,input,crypt,qa);
  const payload={...input,quote:quote.quote,operationId:randomUUID(),firstName:'Тест',phone:'+79990000001',email:'qa@example.test',paymentMethod:method,consent:true,consentVersionId:consent.id,...(shipping&&{deliveryAddress:{region:'Тест',city:'Тест',postal:'000000',street:'Тест',house:'1'}})};
  const {row}=await createOrder(db,session,payload,crypt,'qa91',qa);
  if(prepare){assert.equal((await action(row,'CONFIRM',{lineId:row.items[0].id})).status,200);assert.equal((await action(row,'LOGISTICS_PLAN',{mode:shipping?'SPLIT_SHIPPING':'PICKUP',branchId:a.id})).status,200);}
  return {row,stock,session,payload};
 }
 const request=async(f,scenario)=>({operationId:randomUUID(),orderVersion:(await fresh(f.row.id)).version,scenario});
 const create=(f,input,client=db)=>createPaymentAttempt(client,f.session,f.row.id,input,crypt,qa);
 const hold=f=>db.reservation.findUniqueOrThrow({where:{id:f.row.items[0].reservationId}});

 const fiscal={...qa,FISCALIZATION_ENABLED:'1',FISCALIZATION_MODE:'mock',FISCAL_SYNC_ENABLED:'1',FISCAL_SYNC_BACKOFF_MS:'100',FISCAL_SYNC_MAX_ATTEMPTS:'2'};
 const cfg=fiscalConfig(fiscal),worker=createFiscalWorker(db,fiscal),other=createFiscalWorker(db2,fiscal);
 t.mock.method(globalThis,'fetch',()=>{throw new Error('External I/O prohibited');});
 const due=id=>sql.query('UPDATE "FiscalSyncJob" SET "nextAttemptAt"=clock_timestamp() WHERE "operationId"=$1',[id]);
 const read=id=>db.fiscalOperation.findUniqueOrThrow({where:{id}});
 async function paid({beforeMigration=false}={}){
  const f=await fixture(),p=await create(f,await request(f,'success'));
  if(!beforeMigration)await assert.rejects(createFiscalOperation(db,fiscal,p.id));
  assert.equal((await submitFakePayment(db,p.id,randomUUID(),qa)).status,'SUCCEEDED');
  return {f,p};
 }
 const existing=await paid({beforeMigration:true});
 await sql.query(await readFile(new URL('../prisma/migrations/20261218090400_fiscalization/migration.sql',import.meta.url),'utf8'));
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:existing.p.id}})).status,'SUCCEEDED');
 await worker.tick();
 assert.equal((await db.fiscalOperation.findFirstOrThrow({where:{paymentId:existing.p.id}})).status,'SUCCEEDED');
 for(const [scenario,first,last] of [['success','SUCCEEDED','SUCCEEDED'],['lost_response','UNKNOWN','SUCCEEDED'],['pending','PENDING','SUCCEEDED'],['rate_limit','UNKNOWN','SUCCEEDED'],['server_error','UNKNOWN','SUCCEEDED'],['invalid_response','UNKNOWN','SUCCEEDED'],['reject','FAILED','FAILED'],['unknown','UNKNOWN','UNKNOWN']]){
  const {f,p}=await paid();
  const [a,b]=await Promise.all([createFiscalOperation(db,fiscal,p.id,scenario),createFiscalOperation(db2,fiscal,p.id,scenario)]);
  assert.equal(a.id,b.id);assert.equal(a.amountKopecks,10000n);
  await assert.rejects(createFiscalOperation(db,fiscal,p.id,scenario==='success'?'reject':'success'));
  assert.equal(await db.fiscalItem.count({where:{operationId:a.id}}),1);
  await assert.rejects(db.fiscalItem.deleteMany({where:{operationId:a.id}}));
  await assert.rejects(db.fiscalOperation.update({where:{id:a.id},data:{amountKopecks:1n}}));
  await Promise.all([worker.runOne(),other.runOne()]);
  assert.equal((await read(a.id)).status,first);
  await due(a.id);
  // New worker instance represents a process restart; prior provider evidence is durable.
  await createFiscalWorker(db2,fiscal).runOne();
  assert.equal((await read(a.id)).status,last);
  const job=await db.fiscalSyncJob.findUniqueOrThrow({where:{operationId:a.id}});
  assert.equal(job.status,scenario==='unknown'?'MANUAL_REVIEW':'DONE');
  assert.equal(await db.fiscalCommand.count({where:{operationId:a.id,action:'SUBMIT'}}),1);
  assert.equal(await db.fiscalCommand.count({where:{operationId:a.id,action:'MOCK_RESULT'}}),scenario==='unknown'?0:1);
  assert.equal((await db.payment.findUniqueOrThrow({where:{id:p.id}})).status,'SUCCEEDED');
  assert.equal((await hold(f)).paymentState,'SUCCEEDED');
  assert.equal((await hold(f)).status,'ACTIVE');
 }
 const account=await db.user.create({data:{email:'qa@example.test',emailKey:'qa@example.test',passwordHash:'test',status:'ACTIVE',profile:{create:{}}}});
 const shipping=await fixture({shipping:true,userId:account.id});
 await db.deliverySettings.update({where:{id:1},data:{carriers:['Тестовый перевозчик'],version:{increment:1}}});
 assert.equal((await action(shipping.row,'DELIVERY_QUOTE',{shipments:[{branchId:a.id,carrierName:'Тестовый перевозчик',shippingMethod:'Тест',deliveryKopecks:'101',expectedDeliveryFrom:new Date(Date.now()+86400000).toISOString(),expectedDeliveryTo:new Date(Date.now()+172800000).toISOString()}]})).status,200);
 const plan=await db.orderLogistics.findUniqueOrThrow({where:{orderId:shipping.row.id},include:{quotes:true}});
 await decideDelivery(db,shipping.row.id,shipping.session,null,{operationId:randomUUID(),quoteId:plan.quotes[0].id,accepted:true},crypt,'qa94');
 const shipPay=await create(shipping,await request(shipping,'success'));
 await submitFakePayment(db,shipPay.id,randomUUID(),qa);
 const shipOp=await createFiscalOperation(db,fiscal,shipPay.id);
 const shipItems=await db.fiscalItem.findMany({where:{operationId:shipOp.id}});
 assert.equal(shipItems.length,2);assert.equal(shipItems.find(i=>i.kind==='DELIVERY').amountKopecks,101n);
 assert.equal(shipOp.amountKopecks,10101n);await worker.runOne();
 const {p}=await paid(),op=await createFiscalOperation(db,fiscal,p.id);
 const task=await claimFiscal(db,fiscal,cfg);await beginFiscal(db,fiscal,task,cfg);
 await sql.query('UPDATE "FiscalSyncJob" SET "leaseUntil"=clock_timestamp()-interval \'1 second\' WHERE "operationId"=$1',[op.id]);
 await sql.query('UPDATE "FiscalSyncSlot" SET "leaseUntil"=clock_timestamp()-interval \'1 second\' WHERE id=$1',[task.slotId]);
 const next=await claimFiscal(db2,fiscal,cfg);assert.ok(next);assert.notEqual(next.token,task.token);
 await assert.rejects(finishFiscal(db,fiscal,task,cfg,{status:'UNKNOWN',reason:'UNKNOWN_RESULT'}),e=>e.code==='LEASE_LOST');
 await finishFiscal(db2,fiscal,next,cfg,{status:'UNKNOWN',reason:'UNKNOWN_RESULT'});
 assert.equal((await db.fiscalSyncJob.findUniqueOrThrow({where:{operationId:op.id}})).status,'MANUAL_REVIEW');
 const d=await paid();await worker.tick();assert.equal((await db.fiscalOperation.findFirstOrThrow({where:{paymentId:d.p.id}})).status,'SUCCEEDED');
 await worker.stop();await other.stop();
});
