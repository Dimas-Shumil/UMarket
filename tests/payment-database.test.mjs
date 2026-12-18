import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {isolatedQaDatabase} from './isolated-qa-database.mjs';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {createOrder,cancelOrder,decideDelivery,changeOrderDeliveryAddress} from '../services/order.service.js';
import {adminOrderOperation} from '../services/admin-order.service.js';
import {guestSecret} from '../services/order-access.service.js';
import {createPaymentAttempt,submitFakePayment,recoverFakePayment,createAdminPaymentAttempt} from '../services/payment.service.js';

test('09.1 isolated PostgreSQL: financial snapshots, idempotency, final failure and uncertain payment protection',async t=>{
 const {sql,env,db,db2}=await isolatedQaDatabase(t),crypt=security('ab'.repeat(32));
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
 const f=await fixture(),input=await request(f,'success'),stranger=(await issueSession(db,crypt)).session;
 await assert.rejects(createPaymentAttempt(db,stranger,f.row.id,input,crypt,qa),e=>e.status===404);
 const employee=await db.user.create({data:{email:'other@example.test',emailKey:'other@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'MANAGER'}}},include:{employee:true}});
 await db.employeeBranch.create({data:{employeeId:employee.employee.id,branchId:b.id}});
 const employeeSession=(await issueSession(db,crypt,employee.id,'ADMIN')).session;
 await assert.rejects(createAdminPaymentAttempt(db,employeeSession,f.row.id,input,qa),e=>[403,404].includes(e.status));
 const [p,p2]=await Promise.all([create(f,input),create(f,input,db2)]);assert.equal(p.id,p2.id);assert.equal(p.amountKopecks,10000n);assert.equal((await hold(f)).paymentState,'PENDING');
 await assert.rejects(create(f,await request(f,'success')),e=>e.status===409);
 const snapshot=await db.paymentItem.findFirstOrThrow({where:{paymentId:p.id}});
 await assert.rejects(db.paymentItem.delete({where:{id:snapshot.id}}));
 await assert.rejects(db.payment.update({where:{id:p.id},data:{status:'SUCCEEDED',version:{increment:1}}}));
 await assert.rejects(db.reservation.update({where:{id:(await hold(f)).id},data:{paymentState:'CONFIRMED_UNPAID'}}));
 await assert.rejects(db.item.update({where:{id:f.stock.id},data:{priceKopecks:5000n,version:{increment:1}}}));
 const paid=await submitFakePayment(db,p.id,randomUUID(),qa);assert.equal(paid.status,'SUCCEEDED');assert.equal((await hold(f)).paymentState,'SUCCEEDED');assert.equal((await fresh(f.row.id)).status,'CONFIRMED');
 assert.equal((await db.item.findUniqueOrThrow({where:{id:f.stock.id}})).status,'AT_BRANCH');
 await assert.rejects(create(f,await request(f,'success')),e=>e.status===409);
 const d=await fixture(),decline=await create(d,await request(d,'decline'));assert.equal((await submitFakePayment(db,decline.id,randomUUID(),qa)).status,'CANCELLED');assert.equal((await hold(d)).paymentState,'CONFIRMED_UNPAID');assert.equal((await hold(d)).status,'ACTIVE');
 const next=await create(d,await request(d,'success'));assert.equal(next.attempt,2);assert.equal((await submitFakePayment(db,next.id,randomUUID(),qa)).status,'SUCCEEDED');
 for(const [scenario,first,last] of [['lost_response','UNKNOWN','SUCCEEDED'],['delayed','PENDING','SUCCEEDED'],['unknown','UNKNOWN','UNKNOWN'],['amount_mismatch','UNKNOWN','UNKNOWN'],['duplicate','SUCCEEDED','SUCCEEDED']]){
  const g=await fixture(),attempt=await create(g,await request(g,scenario)),op=randomUUID();
  assert.equal((await submitFakePayment(db,attempt.id,op,qa)).status,first);
  assert.equal((await submitFakePayment(db,attempt.id,op,qa)).status,first);
  if(first==='UNKNOWN'||first==='PENDING'){await assert.rejects(cancelOrder(db,g.row.id,g.session,null,randomUUID(),crypt,'qa91'),e=>e.status===409);assert.equal((await hold(g)).status,'ACTIVE');}
  assert.equal((await recoverFakePayment(db,attempt.id,randomUUID(),qa)).status,last);
  const count=await db.paymentEvent.count({where:{paymentId:attempt.id}});await recoverFakePayment(db,attempt.id,randomUUID(),qa);assert.equal(await db.paymentEvent.count({where:{paymentId:attempt.id}}),count);
 }
 const account=await db.user.create({data:{email:'qa@example.test',emailKey:'qa@example.test',passwordHash:'test',status:'ACTIVE',profile:{create:{}}}});
 const shipping=await fixture({shipping:true,userId:account.id});
 await assert.rejects(create(shipping,await request(shipping,'success')),e=>e.status===409);
 await db.deliverySettings.update({where:{id:1},data:{carriers:['Тестовый перевозчик'],version:{increment:1}}});
 assert.equal((await action(shipping.row,'DELIVERY_QUOTE',{shipments:[{branchId:a.id,carrierName:'Тестовый перевозчик',shippingMethod:'Тест',deliveryKopecks:'100',expectedDeliveryFrom:new Date(Date.now()+86400000).toISOString(),expectedDeliveryTo:new Date(Date.now()+172800000).toISOString()}]})).status,200);
 const plan=await db.orderLogistics.findUniqueOrThrow({where:{orderId:shipping.row.id},include:{quotes:true}}),quote=plan.quotes[0];
 await assert.rejects(create(shipping,await request(shipping,'success')),e=>e.status===409);
 await decideDelivery(db,shipping.row.id,shipping.session,null,{operationId:randomUUID(),quoteId:quote.id,accepted:true},crypt,'qa91');
 const pay=await create(shipping,await request(shipping,'success'));assert.equal(pay.amountKopecks,10100n);assert.equal(pay.deliveryQuoteId,quote.id);
 await assert.rejects(changeOrderDeliveryAddress(db,shipping.row.id,shipping.session,null,{operationId:randomUUID(),version:(await fresh(shipping.row.id)).version,address:{region:'Тест',city:'Тест',postal:'000000',street:'Новая',house:'2'}},crypt,'qa91'));
 const offline=await fixture({method:'CASH'});await assert.rejects(create(offline,await request(offline,'success')),e=>e.status===409);
 const demo=await db.product.create({data:{name:'QA showcase',slug:'demo-showcase-qa',status:'DRAFT',category:{connect:{slug:'rings'}}}});
 const demoItem=await db.item.create({data:{sku:'SHOWCASE-QA91',productId:demo.id,branchId:a.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 await db.product.update({where:{id:demo.id},data:{slug:'qa-renamed',isDemo:false,version:{increment:1}}});
 await db.item.update({where:{id:demoItem.id},data:{isDemo:false,version:{increment:1}}});
 assert.equal((await db.product.findUniqueOrThrow({where:{id:demo.id}})).isDemo,true);assert.equal((await db.item.findUniqueOrThrow({where:{id:demoItem.id}})).isDemo,true);
 await assert.rejects(sql.query('INSERT INTO "Reservation" (id,"itemId","branchId",purpose,"expiresAt") VALUES ($1,$2,$3,\'PURCHASE\',now()+interval \'1 hour\')',[randomUUID(),demoItem.id,a.id]),/Showcase stock/);
});
