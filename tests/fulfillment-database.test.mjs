import {paidOrderOperation} from '../services/fulfillment/fulfillment.service.js';
import {accountPurchase,listAccount} from '../services/account.service.js';
import {claimCookie} from '../services/account-claim.service.js';
import {changeTransfer} from '../services/transfer.service.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {createOrder,cancelOrder,decideDelivery,expireOrder,getOrder,orderDto} from '../services/order.service.js';
import {adminOrderOperation} from '../services/admin-order.service.js';
import {guestSecret,pickupCode} from '../services/order-access.service.js';
import {createPaymentAttempt,submitFakePayment,recoverFakePayment,createAdminPaymentAttempt} from '../services/payment.service.js';

test('09.5 isolated PostgreSQL: paid pickup, split delivery, consolidation, ownership and atomicity',async t=>{
 const {sql,env,db,db2}=await isolatedQaDatabase(t,{beforeMigration:'20261219090500_paid_order_fulfillment'}),crypt=security('ab'.repeat(32));
 const qa={...env,COMMERCE_MODE:'qa',PAYMENT_MODE:'fake',PAID_FULFILLMENT_ENABLED:'1',ORDERS_ENABLED:true,FITTINGS_ENABLED:true,CONSULTATIONS_ENABLED:true,APP_URL:'http://127.0.0.1:3000',HOST:'127.0.0.1'};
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
 async function fixture({shipping=false,userId=null,method='SBP',prepare=true,branches=[a],mode='SPLIT_SHIPPING'}={}){
  const stocks=[];for(const branch of branches)stocks.push(await item(branch));const stock=stocks[0],issued=await issueSession(db,crypt,userId),session=issued.session;
  const list=await db.shoppingList.create({data:userId?{customerId:(await db.customerProfile.findUniqueOrThrow({where:{userId}})).id}:{guestSessionId:session.id}});
  const lines=[];for(const it of stocks)lines.push(await db.cartLine.create({data:{listId:list.id,itemId:it.id}}));
  const input={lineIds:lines.map(l=>l.id),fulfillmentMethod:shipping?'SHIPPING':'PICKUP',...(!shipping&&{pickupBranch:a.publicSlug})};
  const quote=await checkoutQuote(db,session,input,crypt,qa);
  const payload={...input,quote:quote.quote,operationId:randomUUID(),firstName:'Тест',phone:'+79990000001',email:'qa@example.test',paymentMethod:method,consent:true,consentVersionId:consent.id,...(shipping&&{deliveryAddress:{region:'Тест',city:'Тест',postal:'000000',street:'Тест',house:'1'}})};
  const {row}=await createOrder(db,session,payload,crypt,'qa91',qa);
  if(prepare){for(const l of row.items)assert.equal((await action(row,'CONFIRM',{lineId:l.id})).status,200);assert.equal((await action(row,'LOGISTICS_PLAN',{mode:shipping?mode:'PICKUP',branchId:a.id,expectedArrivalAt:new Date(Date.now()+3600000).toISOString()})).status,200);}
  return {row,stock,stocks,session,payload};
 }
 const request=async(f,scenario)=>({operationId:randomUUID(),orderVersion:(await fresh(f.row.id)).version,scenario});
 const create=(f,input,client=db)=>createPaymentAttempt(client,f.session,f.row.id,input,crypt,qa);
 const hold=f=>db.reservation.findUniqueOrThrow({where:{id:f.row.items[0].reservationId}});

 const proceed=(f,input,client=db,session=ownerSession,context=qa)=>paidOrderOperation(client,session,f.row.id,input,'qa95',crypt,context);
 const cmd=async(f,action,extra={})=>({operationId:randomUUID(),version:(await fresh(f.row.id)).version,action,...extra});
 const next=async(f,action,extra={})=>{const out=await proceed(f,await cmd(f,action,extra));assert.equal(out.status,200,JSON.stringify(out));};
 const pay=async f=>{const p=await create(f,await request(f,'success'));assert.equal((await submitFakePayment(db,p.id,randomUUID(),qa)).status,'SUCCEEDED');return p;};
 const buyer=await db.user.create({data:{email:'qa@example.test',emailKey:'qa@example.test',passwordHash:'test',status:'ACTIVE',emailVerifiedAt:new Date(),profile:{create:{}}},include:{profile:true}});
 const stranger=await db.user.create({data:{email:'stranger@example.test',emailKey:'stranger@example.test',passwordHash:'test',status:'ACTIVE',profile:{create:{}}},include:{profile:true}});
 const other=await db.user.create({data:{email:'other@example.test',emailKey:'other@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'MANAGER'}}},include:{employee:true}});
 await db.employeeBranch.create({data:{employeeId:other.employee.id,branchId:b.id}});
 const otherSession=(await issueSession(db,crypt,other.id,'ADMIN')).session;
 const f=await fixture(),p=await pay(f);
 // A previously paid 09.4A order is migrated without releasing the reserve or rewriting payment evidence.
 await sql.query(await readFile(new URL('../prisma/migrations/20261219090500_paid_order_fulfillment/migration.sql',import.meta.url),'utf8'));
 await sql.query(await readFile(new URL('../prisma/migrations/20261219090600_refunds/migration.sql',import.meta.url),'utf8'));
 const paymentEvents=await db.paymentEvent.count({where:{paymentId:p.id}});
 const unpaid=await fixture();assert.equal((await proceed(unpaid,await cmd(unpaid,'PICKUP_PROCESS'))).status,409);
 const uncertain=await create(unpaid,await request(unpaid,'unknown'));assert.equal((await submitFakePayment(db,uncertain.id,randomUUID(),qa)).status,'UNKNOWN');
 assert.equal((await proceed(unpaid,await cmd(unpaid,'PICKUP_PROCESS'))).status,409);
 assert.equal((await hold(f)).paymentState,'SUCCEEDED');
 await assert.rejects(proceed(f,await cmd(f,'PICKUP_PROCESS'),db,ownerSession,{...qa,PAID_FULFILLMENT_ENABLED:'0'}),e=>e.status===503);
 await assert.rejects(proceed(f,await cmd(f,'PICKUP_PROCESS'),db,otherSession),e=>[403,404].includes(e.status));
 await assert.rejects(db.order.update({where:{id:f.row.id},data:{status:'PROCESSING',version:{increment:1}}}));
 await assert.rejects(db.reservation.update({where:{id:f.row.items[0].reservationId},data:{status:'COMPLETED',releasedAt:new Date()}}));
 await assert.rejects(cancelOrder(db,f.row.id,f.session,null,randomUUID(),crypt,'qa95'),e=>e.status===409);
 assert.equal(await expireOrder(db,f.row.id,crypt),null);
 assert.equal(await db.orderIssue.count({where:{orderId:f.row.id}}),0);
 await next(f,'PICKUP_PROCESS');await next(f,'PICKUP_READY');
 const wrong=pickupCode(crypt,f.row.id)==='0000000000000000'?'1111111111111111':'0000000000000000';
 for(let i=0;i<4;i++){const bad=await cmd(f,'PICKUP_HANDED_OVER',{confirmationCode:wrong});assert.equal((await proceed(f,bad)).status,409);assert.equal((await proceed(f,bad)).status,409);assert.equal((await fresh(f.row.id)).failedAttempts,i+1);}
 const complete=await cmd(f,'PICKUP_HANDED_OVER',{confirmationCode:pickupCode(crypt,f.row.id)});
 // An injected failure after the sale write must roll back the entire transaction.
 await sql.query("CREATE FUNCTION qa95_abort() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa95 rollback'; END $$");
 await sql.query('CREATE TRIGGER qa95_abort BEFORE INSERT ON "FulfillmentItem" FOR EACH ROW EXECUTE FUNCTION qa95_abort()');
 await assert.rejects(proceed(f,complete));
 assert.equal((await fresh(f.row.id)).status,'READY_FOR_PICKUP');assert.equal((await hold(f)).status,'ACTIVE');
 assert.equal(await db.offlineSale.count({where:{itemId:f.stock.id}}),0);assert.equal(await db.fulfillmentEvent.count({where:{id:complete.operationId}}),0);
 await sql.query('DROP TRIGGER qa95_abort ON "FulfillmentItem"');await sql.query('DROP FUNCTION qa95_abort()');
 const concurrently=await Promise.all([proceed(f,complete),proceed(f,complete,db2)]);assert.ok(concurrently.every(x=>x.status===200));
 assert.equal((await proceed(f,{...complete,confirmationCode:wrong})).status,409);
 assert.equal((await proceed(f,await cmd(f,'PICKUP_HANDED_OVER',{confirmationCode:pickupCode(crypt,f.row.id)}))).status,409);
 assert.equal((await fresh(f.row.id)).status,'COMPLETED');assert.equal((await hold(f)).status,'COMPLETED');assert.equal((await hold(f)).paymentState,'SUCCEEDED');
 const sale=await db.offlineSale.findUniqueOrThrow({where:{itemId:f.stock.id}});
 assert.equal(sale.paymentMethod,'PREPAID');assert.equal(sale.priceKopecks,10000n);assert.equal((await db.item.findUniqueOrThrow({where:{id:f.stock.id}})).status,'SOLD');
 assert.equal(await db.paymentEvent.count({where:{paymentId:p.id}}),paymentEvents);
 assert.equal(await db.fiscalOperation.count({where:{paymentId:p.id}}),0);
 assert.equal(orderDto(await getOrder(db,f.row.id,f.session,null,crypt),crypt).paymentState,'PAID_ONLINE');
 await assert.rejects(accountPurchase(db,stranger.profile.id,sale.id),e=>e.status===404);
 const buyerSession=(await issueSession(db,crypt,buyer.id)).session;
 await claimCookie(db,buyerSession,f.row.id,guestSecret(crypt,f.row.id),crypt);
 assert.equal((await accountPurchase(db,buyer.profile.id,sale.id)).id,sale.id);
 assert.equal(await db.auditEvent.count({where:{objectId:f.row.id,action:'ORDER_FULFILLED'}}),1);
 await assert.rejects(db.fulfillmentEvent.delete({where:{id:complete.operationId}}));
 await assert.rejects(db.fulfillmentItem.delete({where:{saleId:sale.id}}));

 await db.deliverySettings.update({where:{id:1},data:{carriers:['Тестовый перевозчик'],version:{increment:1}}});
 async function quoteAndPay(f,branches){
  assert.equal((await action(f.row,'DELIVERY_QUOTE',{shipments:branches.map(branch=>({branchId:branch.id,carrierName:'Тестовый перевозчик',shippingMethod:'Тест',deliveryKopecks:'100',expectedDeliveryFrom:new Date(Date.now()+86400000).toISOString(),expectedDeliveryTo:new Date(Date.now()+172800000).toISOString()}))})).status,200);
  const plan=await db.orderLogistics.findUniqueOrThrow({where:{orderId:f.row.id},include:{quotes:{include:{shipments:true}}}}),quote=plan.quotes[0];
  await decideDelivery(db,f.row.id,f.session,null,{operationId:randomUUID(),quoteId:quote.id,accepted:true},crypt,'qa95');
  return {p:await pay(f),shipments:quote.shipments};
 }
 async function deliver(f,sh){
  const shipmentId=sh.id;
  assert.equal((await proceed(f,await cmd(f,'SHIPMENT_DELIVERED',{shipmentId,evidence:'QA подтверждение'}))).status,409);
  await next(f,'SHIPMENT_PREPARING',{shipmentId});await next(f,'SHIPMENT_READY',{shipmentId});await next(f,'SHIPMENT_DISPATCHED',{shipmentId,trackingNumber:'QA-'+shipmentId});
  assert.equal((await db.shipment.findUniqueOrThrow({where:{id:shipmentId}})).status,'PLANNED');
  await next(f,'SHIPMENT_DELIVERED',{shipmentId,evidence:'QA подтверждение'});
 }
 const locked=await fixture();await pay(locked);await next(locked,'PICKUP_PROCESS');await next(locked,'PICKUP_READY');
 const wrongLocked=pickupCode(crypt,locked.row.id)==='0000000000000000'?'1111111111111111':'0000000000000000';
 for(let i=0;i<5;i++)assert.equal((await proceed(locked,await cmd(locked,'PICKUP_HANDED_OVER',{confirmationCode:wrongLocked}))).status,409);
 assert.ok((await fresh(locked.row.id)).blockedUntil>Date.now());
 assert.equal((await proceed(locked,await cmd(locked,'PICKUP_HANDED_OVER',{confirmationCode:pickupCode(crypt,locked.row.id)}))).status,409);
 assert.equal((await hold(locked)).status,'ACTIVE');
 const split=await fixture({shipping:true,branches:[a,b],userId:buyer.id}),sp=await quoteAndPay(split,[a,b]);
 assert.equal(sp.p.amountKopecks,20200n);
 await deliver(split,sp.shipments[0]);assert.equal((await fresh(split.row.id)).status,'PROCESSING');
 assert.equal(await db.fulfillmentItem.count({where:{event:{paymentId:sp.p.id}}}),1);
 assert.equal((await listAccount(db,buyer.profile.id,'collection',{page:1,limit:20},crypt)).total,2);
 await deliver(split,sp.shipments[1]);assert.equal((await fresh(split.row.id)).status,'COMPLETED');
 const dto=orderDto(await getOrder(db,split.row.id,split.session,null,crypt),crypt);assert.equal(dto.totalKopecks,'20200');assert.ok(dto.shipments.every(s=>s.status==='DELIVERED'&&s.trackingNumber));
 assert.equal(await db.fulfillmentItem.count({where:{event:{paymentId:sp.p.id}}}),2);
 assert.equal((await listAccount(db,buyer.profile.id,'collection',{page:1,limit:20},crypt)).total,3);
 const consolidated=await fixture({shipping:true,branches:[a,b],mode:'CONSOLIDATED_SHIPPING'});
 await assert.rejects(create(consolidated,await request(consolidated,'success')),e=>e.status===409);
 let transfer=await db.transfer.findFirstOrThrow({where:{orderItem:{orderId:consolidated.row.id}}});
 const moving=await db.item.findUniqueOrThrow({where:{id:transfer.itemId}});
 for(const c of ['confirm','dispatch','receive']){
  const out=await changeTransfer(db,ownerSession,transfer.id,c,{operationId:randomUUID(),version:transfer.version,...(c==='receive'&&{sku:moving.sku,uin:moving.uin,damaged:false})},'qa95',crypt);
  assert.equal(out.status,200,JSON.stringify(out));transfer=await db.transfer.findUniqueOrThrow({where:{id:transfer.id}});
 }
 const cp=await quoteAndPay(consolidated,[a]);assert.equal(cp.shipments.length,1);assert.equal(cp.p.amountKopecks,20100n);
 await deliver(consolidated,cp.shipments[0]);assert.equal((await fresh(consolidated.row.id)).status,'COMPLETED');
 assert.equal(await db.fulfillmentItem.count({where:{event:{paymentId:cp.p.id}}}),2);
 });
