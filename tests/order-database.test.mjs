import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '../generated/prisma/client.ts';
import {createDatabaseConfig} from '../config/database.js';
import {loadEnv} from '../config/env.js';
import {security} from '../config/auth.js';
import {createApp} from '../app.js';
import {authRouter} from '../routes/auth.routes.js';
import {issueSession} from '../services/account-session.service.js';
import {createCatalog,publicStock} from '../services/catalog.service.js';
import {createOrder,cancelOrder,expireOrder,decideDelivery,changeOrderDeliveryAddress,getOrder,recoverOrder} from '../services/order.service.js';
import {checkoutQuote} from '../services/checkout.service.js';
import {reserveInTransaction,cancelInTransaction,expireDueReservations,createLockedReservation,lockItem} from '../services/reservation.service.js';
import {createTransferInTransaction,changeTransfer} from '../services/transfer.service.js';
import {guestDigest,guestSecret,pickupCode} from '../services/order-access.service.js';
import {sellInTransaction} from '../services/offline-sale.service.js';
import {adminOrderOperation,quoteOrderPrice} from '../services/admin-order.service.js';
import {claimCookie,requestOrderClaim,confirmOrderClaim} from '../services/account-claim.service.js';
import {accountOrder as readAccountOrder,listAccount,listDocuments,accountDocument} from '../services/account.service.js';
import {orderDetail,listOrders,deliveryQuoteHistory} from '../services/order-read.service.js';

test('08.1: isolated PostgreSQL checkout, grouped holds, history, authorization and competing transactions',async t=>{
 assert.equal(process.env.NODE_ENV,'test');const env={...loadEnv(),CATALOG_DEMO:false,LOG_LEVEL:'silent'};
 const schema='orders81_'+randomUUID().replaceAll('-',''),sql=new pg.Client({connectionString:env.DATABASE_URL});let db,db2,server,created=false;
 await sql.connect();t.after(async()=>{try{if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await db?.$disconnect();await db2?.$disconnect();if(created){await sql.query('ROLLBACK');await sql.query('DROP SCHEMA '+schema+' CASCADE');}}finally{await sql.end();}});
 await sql.query('CREATE SCHEMA '+schema);created=true;await sql.query('SET search_path TO '+schema);const dir=new URL('../prisma/migrations/',import.meta.url);
 for(const n of (await readdir(dir,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name).sort())await sql.query(await readFile(new URL(n+'/migration.sql',dir),'utf8'));
 const connect=()=>new PrismaClient({adapter:new PrismaPg(createDatabaseConfig(env,schema),{schema})});db=connect();db2=connect();
 const crypt=security('ab'.repeat(32));
 const [a,b]=await db.branch.findMany({where:{active:true},orderBy:{code:'asc'},take:2});
 const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'Тестовое согласие'}});
 const content='Только тестовые данные';const consent=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content,contentHash:createHash('sha256').update(content).digest('hex'),status:'PUBLISHED',publishedAt:new Date()}});
 const model=await db.product.create({data:{name:'Кольцо исходное',slug:'order-test',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const asset=await db.asset.create({data:{objectKey:'site/images/order-test.webp',mimeType:'image/webp',sizeBytes:12n,checksum:'test-checksum',access:'PUBLIC'}});
 await db.productMedia.create({data:{productId:model.id,assetId:asset.id,kind:'photo'}});
 const item=(branch=a)=>db.item.create({data:{sku:randomUUID().toUpperCase(),productId:model.id,branchId:branch.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 const account=await db.user.create({data:{email:'order@example.test',emailKey:'order@example.test',passwordHash:'test',status:'ACTIVE',profile:{create:{}}},include:{profile:true}});
 const staff=await db.user.create({data:{email:'owner@example.test',emailKey:'owner@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'OWNER'}}},include:{employee:true}});
 const actor=staff.employee;
 async function buyer(items,userId=null){const issued=await issueSession(db,crypt,userId);const owner=userId?{customerId:(await db.customerProfile.findUniqueOrThrow({where:{userId}})).id}:{guestSessionId:issued.session.id};const list=await db.shoppingList.create({data:owner});const lines=[];for(const it of items)lines.push(await db.cartLine.create({data:{listId:list.id,itemId:it.id}}));return {...issued,list,lines,headers:{cookie:'um_session='+issued.token,'x-csrf-token':crypt.digest('csrf',issued.session.tokenDigest)}};}
 const quoteInput=(who,method='PICKUP')=>({lineIds:who.lines.map(l=>l.id),fulfillmentMethod:method,...(method==='PICKUP'&&{pickupBranch:a.publicSlug})});
 async function payload(who,method='PICKUP'){const input=quoteInput(who,method),q=await checkoutQuote(db,who.session,input,crypt);return {...input,quote:q.quote,operationId:randomUUID(),firstName:'Тест',phone:'+79990000001',email:'guest@example.test',paymentMethod:method==='PICKUP'?'CASH':'SBP',consent:true,consentVersionId:consent.id,...(method==='SHIPPING'&&{deliveryAddress:{region:'Тест',city:'Тест',postal:'000000',street:'Тест',house:'1'}})};}
 const make=(who,p,client=db)=>createOrder(client,who.session,p,crypt,'test');
 const available=i=>db.item.count({where:{id:i.id,...publicStock}});
 const tx=(client,fn)=>client.$transaction(fn,{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000});
 const hold=async row=>db.reservation.findMany({where:{id:{in:row.items.map(i=>i.reservationId)}}});
 const x=await item(a),y=await item(b),guest=await buyer([x,y]),p=await payload(guest,'SHIPPING');
 assert.equal(await db.reservation.count(),0);assert.equal(await available(x),1);
 const [first,repeat]=await Promise.all([make(guest,p),make(guest,p,db2)]);const row=first.row;assert.equal(repeat.row.id,row.id);assert.equal(row.items.length,2);assert.equal(row.itemsTotalKopecks,20000n);assert.equal(row.deliveryKopecks,null);assert.equal(row.totalKopecks,null);assert.equal(await db.cartLine.count({where:{listId:guest.list.id}}),0);
 const holds=await hold(row);assert.ok(holds.every(h=>h.origin==='ORDER'&&h.phase==='PENDING_CONFIRMATION'&&h.status==='ACTIVE'&&h.createdById===null&&+h.expiresAt===+row.confirmationDueAt));assert.equal(await available(x),0);assert.equal(await available(y),0);
 await assert.rejects(make(guest,{...p,firstName:'Подмена'}),e=>e.status===409);
 await assert.rejects(db.orderItem.update({where:{id:row.items[0].id},data:{unitPriceKopecks:1n}}));
 await assert.rejects(db.reservation.update({where:{id:holds[0].id},data:{status:'CANCELLED',releasedAt:new Date()}}));
 await assert.rejects(db.branch.update({where:{id:b.id},data:{active:false}}));
 await assert.rejects(db.product.update({where:{id:model.id},data:{status:'ARCHIVED'}}));
 await assert.rejects(db.asset.update({where:{id:asset.id},data:{state:'DELETING',access:'PRIVATE'}}));
 const cancelled=await tx(db,x=>cancelInTransaction(x,actor,{reservationId:holds[0].id,operationId:randomUUID()},'test'));assert.equal(cancelled.status,409);
 const transfer=await tx(db,z=>createTransferInTransaction(z,actor,{itemId:x.id,version:2,destinationBranchId:b.id,purpose:'PURCHASE',reason:'Тест',expectedArrivalAt:new Date(Date.now()+3600000).toISOString(),operationId:randomUUID()}));assert.equal(transfer.status,409);
 const sale=await tx(db,z=>sellInTransaction(z,actor,{itemId:x.id,operationId:randomUUID(),reservationId:holds.find(h=>h.itemId===x.id).id,version:2},'test',crypt));assert.equal(sale.status,409);
 await db.product.update({where:{id:model.id},data:{name:'Новое название',version:{increment:1}}});await db.item.update({where:{id:x.id},data:{priceKopecks:20000n,version:{increment:1}}});
 assert.equal((await db.orderItem.findFirst({where:{itemId:x.id}})).snapshot.name,'Кольцо исходное');assert.equal((await db.orderItem.findFirst({where:{itemId:x.id}})).unitPriceKopecks,10000n);
 server=createApp({env,probe:async()=>1,rateLimitOptions:{limit:500},apiRouter:authRouter(db,crypt,env),catalog:createCatalog(db)}).listen(0,'127.0.0.1');await once(server,'listening');const host='http://127.0.0.1:'+server.address().port;
 const stranger=await issueSession(db,crypt),call=(path,who=guest,method='GET',body)=>fetch(host+path,{method,headers:{...who.headers,origin:env.APP_URL,...(body&&{'content-type':'application/json'})},...(body&&{body:JSON.stringify(body)})});
 assert.equal((await call('/api/orders/'+row.id,{headers:{cookie:'um_session='+stranger.token}})).status,404);
 const got=await call('/api/orders/operations/'+p.operationId);assert.equal(got.status,200);assert.match(got.headers.get('set-cookie'),/HttpOnly/i);assert.equal((await got.json()).id,row.id);
 const cookie=got.headers.get('set-cookie').split(';')[0];const guestAccess=await fetch(host+'/api/orders/'+row.id,{headers:{cookie}});assert.equal(guestAccess.status,200);
 assert.equal((await call('/api/orders/'+row.id+'/cancel',{headers:{cookie:guest.headers.cookie}},'POST',{operationId:randomUUID()})).status,403);
 const op=randomUUID();const done=await cancelOrder(db,row.id,guest.session,null,op,crypt,'test');assert.equal(done.status,'CANCELLED');assert.ok((await hold(row)).every(h=>h.status==='CANCELLED'));assert.equal(await available(x),1);assert.equal(await available(y),1);
 assert.equal((await cancelOrder(db2,row.id,guest.session,null,op,crypt,'test')).status,'CANCELLED');assert.equal((await make(guest,p)).row.status,'CANCELLED');
 // 08.5: guest possession plus verified original email, not contact matching alone.
 const claimUser=await db.user.create({data:{email:'guest@example.test',emailKey:'guest@example.test',passwordHash:'test',status:'ACTIVE',emailVerifiedAt:new Date(),profile:{create:{}}},include:{profile:true}});
 const claimed=await issueSession(db,crypt,claimUser.id),wrong=await issueSession(db,crypt,account.id);
 await assert.rejects(claimCookie(db,wrong.session,row.id,guestSecret(crypt,row.id),crypt));
 const result=await claimCookie(db,claimed.session,row.id,guestSecret(crypt,row.id),crypt);assert.equal(result.id,row.id);
 assert.equal((await readAccountOrder(db,claimUser.profile.id,row.id,crypt)).id,row.id);
 await assert.rejects(readAccountOrder(db,account.profile.id,row.id,crypt),e=>e.status===404);
 await assert.rejects(getOrder(db,row.id,guest.session,guestSecret(crypt,row.id),crypt),e=>e.status===404);
 await assert.rejects(recoverOrder(db,guest.session,p.operationId,crypt),e=>e.status===404);
 assert.equal(await db.orderAccountLink.count({where:{orderId:row.id}}),1);
 assert.equal((await listAccount(db,claimUser.profile.id,'orders',{page:1,limit:20,status:'cancelled',sort:'newest'},crypt)).total,1);
 const emailGuest=await buyer([await item()]),emailOrder=(await make(emailGuest,await payload(emailGuest))).row;
 await requestOrderClaim(db,claimed.session,emailOrder.number,crypt);
 const mail=await db.outboxMessage.findFirstOrThrow({where:{kind:'ORDER_ACCOUNT_CLAIM'}}),secret=crypt.open(mail.payload).secret;
 await assert.rejects(confirmOrderClaim(db,claimed.session,emailOrder.number,'x'.repeat(43),crypt),e=>e.status===404);
 assert.equal((await confirmOrderClaim(db,claimed.session,emailOrder.number,secret,crypt)).id,emailOrder.id);
 await assert.rejects(getOrder(db,emailOrder.id,emailGuest.session,guestSecret(crypt,emailOrder.id),crypt),e=>e.status===404);
 await cancelOrder(db,emailOrder.id,claimed.session,null,randomUUID(),crypt,'test');

 const u=await item(),v=await item(),g1=await buyer([u,v]),g2=await buyer([u]);const q1=await payload(g1),q2=await payload(g2);
 const competing=await Promise.allSettled([make(g1,q1),make(g2,q2,db2)]);assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);const winner=competing.find(x=>x.status==='fulfilled').value.row;assert.equal(await db.reservation.count({where:{itemId:u.id,status:'ACTIVE'}}),1);assert.equal(await db.reservation.count({where:{itemId:v.id,status:'ACTIVE'}}),winner.items.length===2?1:0);
 const c=await item(),d=await item(),accountBuyer=await buyer([c,d],account.id),q=await payload(accountBuyer);
 // The second item changes after the quote: no order, hold or cart deletion may survive.
 await db.item.update({where:{id:d.id},data:{priceKopecks:15000n,version:{increment:1}}});
 await assert.rejects(make(accountBuyer,q),e=>e.status===409);assert.equal(await db.reservation.count({where:{itemId:{in:[c.id,d.id]},status:'ACTIVE'}}),0);assert.equal(await db.cartLine.count({where:{listId:accountBuyer.list.id}}),2);
 const qFresh=await payload(accountBuyer);const accountOrder=(await make(accountBuyer,qFresh)).row;assert.equal(accountOrder.customerId,account.profile.id);assert.equal(accountOrder.totalKopecks,25000n);assert.equal(accountOrder.deliveryKopecks,0n);
 const accountHold=(await hold(accountOrder))[0];await db.reservation.update({where:{id:accountHold.id},data:{paymentState:'UNKNOWN'}});await assert.rejects(cancelOrder(db,accountOrder.id,accountBuyer.session,null,randomUUID(),crypt,'test'),e=>e.status===409);assert.equal(await db.reservation.count({where:{id:{in:(await hold(accountOrder)).map(h=>h.id)},status:'ACTIVE'}}),2);
 // Concurrent independent staff reservation against checkout.
 const raceItem=await item(),raceBuyer=await buyer([raceItem]),racePayload=await payload(raceBuyer);
 const race=await Promise.allSettled([make(raceBuyer,racePayload),tx(db2,z=>reserveInTransaction(z,actor,{itemId:raceItem.id,purpose:'FITTING',operationId:randomUUID(),customerName:'Тест',customerPhone:'+79990000002'},'test',crypt))]);
 assert.equal(await db.reservation.count({where:{itemId:raceItem.id,status:'ACTIVE'}}),1);assert.ok(race[0].status==='fulfilled'?race[1].status==='fulfilled'&&race[1].value.status===409:race[1].status==='fulfilled'&&race[1].value.status===201);
 // Independent connections: checkout must not win together with an offline sale or transfer.
 const saleItem=await item(),saleBuyer=await buyer([saleItem]),salePayload=await payload(saleBuyer),saleSettings=await db.salesSettings.findUniqueOrThrow({where:{id:1}});
 const saleRace=await Promise.allSettled([make(saleBuyer,salePayload),tx(db2,z=>sellInTransaction(z,actor,{itemId:saleItem.id,operationId:randomUUID(),version:saleItem.version,settingsVersion:saleSettings.version,expectedCatalogKopecks:'10000',expectedBaseKopecks:'10000',expectedTotalKopecks:'10000',discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH'},'test',crypt))]);
 assert.equal(saleRace[1].status,'fulfilled');assert.equal(saleRace[1].value.status,saleRace[0].status==='fulfilled'?409:201);
 assert.equal((await db.offlineSale.count({where:{itemId:saleItem.id}}))+(await db.reservation.count({where:{itemId:saleItem.id,status:'ACTIVE'}})),1);
 const moveItem=await item(),moveBuyer=await buyer([moveItem]),movePayload=await payload(moveBuyer);
 const moveRace=await Promise.allSettled([make(moveBuyer,movePayload),tx(db2,z=>createTransferInTransaction(z,actor,{itemId:moveItem.id,version:moveItem.version,destinationBranchId:b.id,purpose:'STOCK',reason:'Тест',expectedArrivalAt:new Date(Date.now()+3600000).toISOString(),operationId:randomUUID()},'test'))]);
 assert.equal(moveRace[1].status,'fulfilled');assert.equal(moveRace[1].value.status,moveRace[0].status==='fulfilled'?409:201);
 assert.equal((await db.transfer.count({where:{itemId:moveItem.id}}))+(await db.reservation.count({where:{itemId:moveItem.id,status:'ACTIVE'}})),1);
 // Before deadline, expiry must not release stock.
 assert.equal(await expireOrder(db,accountOrder.id),null);await expireDueReservations(db);assert.equal((await db.order.findUniqueOrThrow({where:{id:accountOrder.id}})).status,'PENDING_CONFIRMATION');
 // Actual API creation + strict validation. Never accept client prices or foreign cart lines.
 const apiItem=await item(),apiBuyer=await buyer([apiItem]),apiQuote=quoteInput(apiBuyer);
 assert.equal((await call('/api/checkout/quote',apiBuyer,'POST',{...apiQuote,lineIds:guest.lines.map(l=>l.id)})).status,409);
 const quoted=await call('/api/checkout/quote',apiBuyer,'POST',apiQuote);assert.equal(quoted.status,200);const apiCalc=await quoted.json();
 const apiPayload={...apiQuote,operationId:randomUUID(),quote:apiCalc.quote,firstName:'Тест',phone:'+79990000001',email:'api@example.test',paymentMethod:'CASH',consent:true,consentVersionId:consent.id};
 assert.equal((await call('/api/orders',apiBuyer,'POST',{...apiPayload,itemsTotalKopecks:'1'})).status,400);
 const apiCreated=await call('/api/orders',apiBuyer,'POST',apiPayload);assert.equal(apiCreated.status,201);const apiOrder=await apiCreated.json();assert.equal(apiOrder.itemsTotalKopecks,'10000');assert.equal((await call('/api/orders',apiBuyer,'POST',apiPayload)).status,200);
 // Force an error on the second line: the first hold, order, audit and cart deletion must roll back.
 const f=await item(),g=await item(),rollbackBuyer=await buyer([f,g]),rollbackPayload=await payload(rollbackBuyer),last=[f.id,g.id].sort()[1];
 await sql.query(`CREATE FUNCTION fail_order_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."itemId"='${last}'::uuid THEN RAISE EXCEPTION 'test rollback'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_order_test BEFORE INSERT ON "OrderItem" FOR EACH ROW EXECUTE FUNCTION fail_order_test();`);
 try{await assert.rejects(make(rollbackBuyer,rollbackPayload));assert.equal(await db.order.count({where:{guestSessionId:rollbackBuyer.session.id}}),0);assert.equal(await db.reservation.count({where:{itemId:{in:[f.id,g.id]}}}),0);assert.equal(await db.cartLine.count({where:{listId:rollbackBuyer.list.id}}),2);}finally{await sql.query('DROP TRIGGER fail_order_test ON "OrderItem"; DROP FUNCTION fail_order_test();');}
 // Backdated fixture: use the same schema invariants and common hold primitive; no sleeps or changes to immutable dates.
 async function dueFixture(unsafe=false){
   const stock=[await item(),await item()],issued=await issueSession(db,crypt),id=randomUUID(),createdAt=new Date(Date.now()-120000),due=new Date(+createdAt+60000);
   await tx(db,async z=>{for(const it of [...stock].sort((a,b)=>a.id.localeCompare(b.id)))await lockItem(z,it.id);
     const event=await z.consentEvent.create({data:{guestSessionId:issued.session.id,versionId:consent.id,purpose:'personal-data-consent',action:'ACCEPT'}});
     await z.order.create({data:{id,guestSessionId:issued.session.id,guestAccessDigest:guestDigest(crypt,id,guestSecret(crypt,id)),guestAccessExpiresAt:new Date(Date.now()+86400000),firstName:'Тест',phone:'+79990000000',email:'due@example.test',fulfillmentMethod:'PICKUP',paymentMethod:'CASH',pickupBranchId:a.id,itemsTotalKopecks:20000n,deliveryKopecks:0n,totalKopecks:20000n,createdAt,confirmationDueAt:due,consentId:event.id}});
     for(const it of stock){const h=await createLockedReservation(z,{itemId:it.id,branchId:it.branchId,origin:'ORDER',phase:'PENDING_CONFIRMATION',purpose:'PICKUP',createdAt,expiresAt:due,reservedPriceKopecks:it.priceKopecks,customerName:'Тест',customerPhone:'+79990000000',policyVersion:1},crypt,'test');await z.orderItem.create({data:{orderId:id,itemId:it.id,productId:it.productId,sourceBranchId:it.branchId,reservationId:h.id,unitPriceKopecks:it.priceKopecks,snapshot:{name:model.name,photoRefs:[]}}});if(unsafe&&it.id===stock[0].id)await z.reservation.update({where:{id:h.id},data:{paymentState:'UNKNOWN'}});}
   });return {id,stock};
 }
 const due=await dueFixture(),unsafe=await dueFixture(true);await expireDueReservations(db);assert.equal((await db.order.findUniqueOrThrow({where:{id:due.id}})).cancelReason,'CONFIRMATION_TIMEOUT');assert.equal(await db.reservation.count({where:{itemId:{in:due.stock.map(i=>i.id)},status:'EXPIRED'}}),2);assert.equal((await db.order.findUniqueOrThrow({where:{id:unsafe.id}})).status,'PENDING_CONFIRMATION');assert.equal(await db.reservation.count({where:{itemId:{in:unsafe.stock.map(i=>i.id)},status:'ACTIVE'}}),2);
 // 08.2: real administrative sessions, multi-branch checks, immutable holds and sale receipts.
 const ownerSession=(await issueSession(db,crypt,staff.id,'ADMIN')).session;
 async function branchStaff(branch){const email=randomUUID()+'@example.test';const u=await db.user.create({data:{email,emailKey:email,passwordHash:'test',status:'ACTIVE',employee:{create:{role:'STAFF'}}},include:{employee:true}});await db.employeeBranch.create({data:{employeeId:u.employee.id,branchId:branch.id}});return {actor:u.employee,session:(await issueSession(db,crypt,u.id,'ADMIN')).session};}
 const sa=await branchStaff(a),sb=await branchStaff(b);
 const fresh=id=>db.order.findUniqueOrThrow({where:{id}});
 async function action(r,kind,data={},session=ownerSession,client=db){return adminOrderOperation(client,session,r.id,kind,{operationId:randomUUID(),version:(await fresh(r.id)).version,...data},'test82',crypt);}
 const ma=await item(a),mb=await item(b),multiBuyer=await buyer([ma,mb]),multi=(await make(multiBuyer,await payload(multiBuyer,'SHIPPING'))).row;
 const la=multi.items.find(l=>l.itemId===ma.id),lb=multi.items.find(l=>l.itemId===mb.id),originalHolds=(await hold(multi)).map(h=>h.id).sort();
 const scoped=await orderDetail(db,sa.actor,multi.id);assert.equal(scoped.email,null);assert.equal(scoped.items.find(l=>l.id===lb.id).snapshot,undefined);assert.equal(scoped.items.find(l=>l.id===la.id).canConfirm,true);
 assert.ok((await listOrders(db,sa.actor,{q:multi.number})).rows.some(r=>r.id===multi.id));assert.ok(!(await listOrders(db,sa.actor,{q:multiBuyer.session.id})).rows.some(r=>r.id===multi.id));
 await assert.rejects(action(multi,'CONFIRM',{lineId:lb.id},sa.session),e=>e.status===404);
 const oldVersion=(await fresh(multi.id)).version;
 assert.equal((await action(multi,'CONFIRM',{lineId:la.id},sa.session)).status,200);assert.ok((await hold(multi)).every(h=>h.phase==='PENDING_CONFIRMATION'&&h.status==='ACTIVE'));
 assert.equal((await action(multi,'CONFIRM',{lineId:lb.id,version:oldVersion},sb.session)).status,409);
 assert.equal((await action(multi,'CONFIRM',{lineId:lb.id},sb.session,db2)).status,200);
 const confirmed=await fresh(multi.id);assert.equal(confirmed.status,'CONFIRMED');assert.equal(+confirmed.reserveUntil-+confirmed.confirmedAt,48*3600000);assert.deepEqual((await hold(multi)).map(h=>h.id).sort(),originalHolds);assert.ok((await hold(multi)).every(h=>h.phase==='CONFIRMED'&&h.status==='ACTIVE'));
 assert.equal((await action(multi,'PROCESS')).status,409);assert.equal((await action(multi,'ADMIN_CANCEL',{reason:'Тест отмены'})).status,200);
 // Same-branch pickup: historical price, code verification and all-or-nothing sale.
 const pa=await item(),pb=await item();
 // The same asset can legitimately document two distinct physical purchases.
 await db.itemDocument.createMany({data:[pa,pb].map(it=>({itemId:it.id,assetId:asset.id,kind:'qa-description',caption:'QA document'}))});
 const pickupBuyer=await buyer([pa,pb]),pickup=(await make(pickupBuyer,await payload(pickupBuyer))).row;
 const orderDocs=await db.orderItemDocument.findMany({where:{orderItemId:{in:pickup.items.map(l=>l.id)}},orderBy:{id:'asc'}});assert.equal(orderDocs.length,2);
 const dq={page:1,limit:1};assert.equal((await listDocuments(db,claimUser.profile.id,dq)).total,0);

 for(const l of pickup.items)assert.equal((await action(pickup,'CONFIRM',{lineId:l.id},sa.session)).status,200);
 await assert.rejects(db.order.update({where:{id:pickup.id},data:{status:'READY_FOR_PICKUP',version:{increment:1}}}));
 await db.item.update({where:{id:pa.id},data:{priceKopecks:9000n,version:{increment:1}}});
 const priceInput={lines:pickup.items.map(l=>({lineId:l.id,discountMode:'percent',discountValue:'500',reason:'Согласованная скидка'}))};
 const quote=await quoteOrderPrice(db,sa.session,pickup.id,priceInput,crypt);assert.equal(quote.status,200);assert.equal(quote.result.totalKopecks,'18050');
 assert.equal((await action(pickup,'PRICE',{...priceInput,proof:quote.result.proof},sa.session)).status,200);assert.equal((await fresh(pickup.id)).agreedItemsKopecks,18050n);
 assert.equal((await action(pickup,'PROCESS',{},sa.session)).status,200);assert.equal((await action(pickup,'READY',{},sa.session)).status,200);
 const saleData={expectedTotalKopecks:'18050',paymentMethod:'CASH',paymentReceived:true,confirmationCode:pickupCode(crypt,pickup.id)};
 assert.equal((await action(pickup,'COMPLETE',{...saleData,confirmationCode:'0000000000000000'},sa.session)).status,409);assert.equal((await fresh(pickup.id)).failedAttempts,1);
 const saleRequest={...saleData,operationId:randomUUID(),version:(await fresh(pickup.id)).version};
 const lastSale=[pa.id,pb.id].sort()[1];await sql.query(`CREATE FUNCTION fail_sale82_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."itemId"='${lastSale}'::uuid THEN RAISE EXCEPTION 'test rollback'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_sale82_test BEFORE INSERT ON "OfflineSale" FOR EACH ROW EXECUTE FUNCTION fail_sale82_test();`);
 try{await assert.rejects(adminOrderOperation(db,sa.session,pickup.id,'COMPLETE',saleRequest,'test82',crypt));assert.equal((await fresh(pickup.id)).status,'READY_FOR_PICKUP');assert.equal(await db.offlineSale.count({where:{itemId:{in:[pa.id,pb.id]}}}),0);assert.ok((await hold(pickup)).every(h=>h.status==='ACTIVE'));}finally{await sql.query('DROP TRIGGER fail_sale82_test ON "OfflineSale"; DROP FUNCTION fail_sale82_test();');}
 const completed=await Promise.all([db,db2].map(client=>adminOrderOperation(client,sa.session,pickup.id,'COMPLETE',saleRequest,'test82',crypt)));assert.ok(completed.every(r=>r.status===200));assert.equal((await fresh(pickup.id)).status,'COMPLETED');assert.equal(await db.offlineSale.count({where:{itemId:{in:[pa.id,pb.id]}}}),2);assert.equal(await db.item.count({where:{id:{in:[pa.id,pb.id]},status:'SOLD'}}),2);assert.ok((await hold(pickup)).every(h=>h.status==='COMPLETED'));assert.equal((await action(pickup,'ADMIN_CANCEL',{reason:'Тест отмены'})).status,409);
 // A completed guest order enters the account only through its normal claim.
 const saleDocs=await db.offlineSaleDocument.findMany({where:{sale:{itemId:{in:[pa.id,pb.id]}}},orderBy:{id:'asc'}});assert.equal(saleDocs.length,2);
 assert.equal((await listDocuments(db,claimUser.profile.id,dq)).total,0);
 await claimCookie(db,claimed.session,pickup.id,guestSecret(crypt,pickup.id),crypt);
 const firstDoc=await listDocuments(db,claimUser.profile.id,dq),secondDoc=await listDocuments(db,claimUser.profile.id,{...dq,page:2}),lastDoc=await listDocuments(db,claimUser.profile.id,{...dq,page:3});
 for(const pg of [firstDoc,secondDoc,lastDoc])assert.equal(pg.total,2);
 assert.deepEqual([...firstDoc.rows,...secondDoc.rows].map(r=>r.id),saleDocs.map(r=>r.id));assert.deepEqual(lastDoc.rows,[]);
 assert.equal((await listDocuments(db,account.profile.id,dq)).total,0);
 for(const d of [...orderDocs,...saleDocs]){assert.equal((await accountDocument(db,claimUser.profile.id,d.id)).assetId,asset.id);await assert.rejects(accountDocument(db,account.profile.id,d.id),e=>e.status===404);}
 assert.equal(await db.orderItemDocument.count({where:{id:{in:orderDocs.map(r=>r.id)}}}),2);assert.equal(await db.offlineSaleDocument.count({where:{id:{in:saleDocs.map(r=>r.id)}}}),2);
 // Missing item stays out of the catalog; unsafe payment does not release the group.
 const missing=await item(),other=await item(),badBuyer=await buyer([missing,other]),bad=(await make(badBuyer,await payload(badBuyer))).row;
 assert.equal((await action(bad,'REJECT',{lineId:bad.items.find(l=>l.itemId===missing.id).id,reason:'Не найдено при проверке',cancelReason:'ITEM_UNAVAILABLE'},sa.session)).status,200);assert.equal((await fresh(bad.id)).status,'CANCELLED');assert.equal((await db.item.findUniqueOrThrow({where:{id:missing.id}})).status,'INSPECTION');assert.equal(await available(other),1);
 const locked=await item(),lockedBuyer=await buyer([locked]),lockedOrder=(await make(lockedBuyer,await payload(lockedBuyer))).row;await db.reservation.update({where:{id:lockedOrder.items[0].reservationId},data:{paymentState:'UNKNOWN'}});
 assert.equal((await action(lockedOrder,'REJECT',{lineId:lockedOrder.items[0].id,reason:'Не найдено при проверке',cancelReason:'ITEM_UNAVAILABLE'},sa.session)).status,409);assert.equal((await fresh(lockedOrder.id)).status,'PENDING_CONFIRMATION');assert.ok((await hold(lockedOrder)).every(h=>h.status==='ACTIVE'));assert.equal(await db.orderIssue.count({where:{orderId:lockedOrder.id}}),2);

 // 08.3: move an order reservation without releasing or replacing it.
 const local83=await item(a),remote83=await item(b),who83=await buyer([local83,remote83]),order83=(await make(who83,await payload(who83))).row;
 for(const l of order83.items)assert.equal((await action(order83,'CONFIRM',{lineId:l.id})).status,200);
 const ids83=(await hold(order83)).map(h=>h.id).sort();
 assert.equal((await action(order83,'LOGISTICS_PLAN',{mode:'PICKUP',branchId:a.id,expectedArrivalAt:new Date(Date.now()+86400000).toISOString()})).status,200);
 const plan83=await db.orderLogistics.findUniqueOrThrow({where:{orderId:order83.id}}),move83=await db.transfer.findFirstOrThrow({where:{orderLogisticsId:plan83.id}});
 const moveAction=async(command,extra={})=>changeTransfer(db,ownerSession,move83.id,command,{operationId:randomUUID(),version:(await db.transfer.findUniqueOrThrow({where:{id:move83.id}})).version,...extra},'test83');
 assert.equal((await action(order83,'PROCESS')).status,409);
 assert.equal((await moveAction('confirm')).status,200);assert.equal((await moveAction('dispatch')).status,200);
 assert.equal((await db.item.findUniqueOrThrow({where:{id:remote83.id}})).status,'IN_TRANSIT');
 assert.deepEqual((await hold(order83)).map(h=>h.id).sort(),ids83);
 assert.ok((await hold(order83)).every(h=>h.status==='ACTIVE'));
 await assert.rejects(db.reservation.update({where:{id:move83.reservationId},data:{status:'CANCELLED',releasedAt:new Date()}}));
 assert.equal((await moveAction('receive',{sku:remote83.sku,uin:null,damaged:false})).status,200);
 assert.equal((await db.item.findUniqueOrThrow({where:{id:remote83.id}})).branchId,a.id);
 assert.ok((await hold(order83)).every(h=>h.branchId===a.id&&h.status==='ACTIVE'));
 assert.equal(new Set((await hold(order83)).map(h=>+h.expiresAt)).size,1);
 assert.equal((await action(order83,'PROCESS')).status,200);
 // 08.3: versioned split-shipping quote, explicit consent, address invalidation.
 const ship83=await buyer([await item(a),await item(b)]),shipping83=(await make(ship83,await payload(ship83,'SHIPPING'))).row;
 for(const l of shipping83.items)assert.equal((await action(shipping83,'CONFIRM',{lineId:l.id})).status,200);
 assert.equal((await action(shipping83,'LOGISTICS_PLAN',{mode:'SPLIT_SHIPPING',branchId:a.id})).status,200);
 await db.deliverySettings.update({where:{id:1},data:{carriers:['Тестовый перевозчик'],version:{increment:1}}});
 const shipments83=[a,b].map(branch=>({branchId:branch.id,carrierName:'Тестовый перевозчик',shippingMethod:'Тест',deliveryKopecks:'100',expectedDeliveryFrom:new Date(Date.now()+86400000).toISOString(),expectedDeliveryTo:new Date(Date.now()+172800000).toISOString()}));
 assert.equal((await action(shipping83,'DELIVERY_QUOTE',{shipments:shipments83})).status,200);
 const sp83=await db.orderLogistics.findUniqueOrThrow({where:{orderId:shipping83.id},include:{quotes:{include:{shipments:true}}}}),quote83=sp83.quotes[0];
 assert.equal(quote83.deliveryKopecks,200n);assert.equal(quote83.totalKopecks,20200n);assert.equal(quote83.shipments.length,2);
 await assert.rejects(db.shipment.update({where:{id:quote83.shipments[0].id},data:{status:'SHIPPED'}}));
 const secret83=guestSecret(crypt,shipping83.id);
 await decideDelivery(db,shipping83.id,ship83.session,secret83,{operationId:randomUUID(),quoteId:quote83.id,accepted:true},crypt,'test83');
 assert.equal((await db.deliveryConsent.findUniqueOrThrow({where:{quoteId:quote83.id}})).accepted,true);
 await changeOrderDeliveryAddress(db,shipping83.id,ship83.session,secret83,{operationId:randomUUID(),version:(await fresh(shipping83.id)).version,address:{region:'Тест',city:'Тест',postal:'000000',street:'Новая',house:'2'}},crypt,'test83');
 await assert.rejects(decideDelivery(db,shipping83.id,ship83.session,secret83,{operationId:randomUUID(),quoteId:quote83.id,accepted:true},crypt,'test83'));
 assert.equal((await action(shipping83,'DELIVERY_QUOTE',{shipments:shipments83})).status,200);
 assert.equal(await db.deliveryQuote.count({where:{logisticsId:sp83.id}}),2);
 const historical=await deliveryQuoteHistory(db,actor,shipping83.id,{page:1,limit:10});assert.equal(historical.total,2);assert.equal(historical.rows[1].accepted,true);assert.equal(historical.rows[1].current,false);assert.equal(historical.rows[0].current,true);
 await assert.rejects(db.orderLogistics.update({where:{id:sp83.id},data:{coordinatorBranchId:b.id,version:{increment:1}}}));
 assert.equal((await action(shipping83,'LOGISTICS_PLAN',{mode:'SPLIT_SHIPPING',branchId:b.id,reason:'Смена ответственного филиала'})).status,200);
 assert.equal((await db.orderLogistics.findUniqueOrThrow({where:{id:sp83.id}})).coordinatorBranchId,b.id);
 assert.ok((await deliveryQuoteHistory(db,actor,shipping83.id,{page:1,limit:10})).rows.every(q=>!q.current));
 // Concurrent dispatch vs. buyer cancellation: never release a travelling item.
 {
 const raceItem=await item(b),raceBuyer=await buyer([raceItem]),raceOrder=(await make(raceBuyer,await payload(raceBuyer))).row;
 assert.equal((await action(raceOrder,'CONFIRM',{lineId:raceOrder.items[0].id})).status,200);
 assert.equal((await action(raceOrder,'LOGISTICS_PLAN',{mode:'PICKUP',branchId:a.id,expectedArrivalAt:new Date(Date.now()+86400000).toISOString()})).status,200);
 const racePlan=await db.orderLogistics.findUniqueOrThrow({where:{orderId:raceOrder.id}}),raceMove=await db.transfer.findFirstOrThrow({where:{orderLogisticsId:racePlan.id}});
 assert.equal((await changeTransfer(db,ownerSession,raceMove.id,'confirm',{operationId:randomUUID(),version:raceMove.version},'race83')).status,200);
 const beforeRace=await db.transfer.findUniqueOrThrow({where:{id:raceMove.id}});
 const [dispatched,cancelled]=await Promise.all([changeTransfer(db2,ownerSession,raceMove.id,'dispatch',{operationId:randomUUID(),version:beforeRace.version},'race83'),cancelOrder(db,raceOrder.id,raceBuyer.session,guestSecret(crypt,raceOrder.id),randomUUID(),crypt,'race83')]);
 assert.ok([200,409].includes(dispatched.status));assert.ok(cancelled);assert.ok((await hold(raceOrder)).every(h=>h.status==='ACTIVE'));
 const afterRace=await db.transfer.findUniqueOrThrow({where:{id:raceMove.id}});
 if(afterRace.status==='IN_TRANSIT')assert.equal((await changeTransfer(db,ownerSession,afterRace.id,'receive',{operationId:randomUUID(),version:afterRace.version,sku:raceItem.sku,uin:null,damaged:false},'race83')).status,200);
 else {assert.equal(afterRace.status,'READY');assert.equal((await action(raceOrder,'ADMIN_CANCEL',{reason:'Подтверждена отмена покупателя'})).status,200);}
 assert.equal((await fresh(raceOrder.id)).status,'CANCELLED');assert.ok((await hold(raceOrder)).every(h=>h.status==='CANCELLED'));
 }


});
