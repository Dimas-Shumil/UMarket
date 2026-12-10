import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {PrismaClient} from '../generated/prisma/client.ts';
import {createDatabaseConfig} from '../config/database.js';
import {loadEnv} from '../config/env.js';
import {security} from '../config/auth.js';
import {issueSession} from '../services/account-session.service.js';
import {createFitting,cancelFitting,adminFittingCommand,buyerFitting} from '../services/fitting.service.js';
import {assignmentOptions} from '../services/request-admin-policy.js';
import {createConsultation,adminConsultationCommand} from '../services/consultation.service.js';
import {cancelInTransaction,reservationCode} from '../services/reservation.service.js';
import {sellInTransaction} from '../services/offline-sale.service.js';
import {changeTransfer} from '../services/transfer.service.js';
import {accountPurchase,listAccount,purchaseDto} from '../services/account.service.js';
import {auditTransfer} from '../services/transfer-policy.js';

test('08.4: isolated PostgreSQL fitting, competing holds, sale, transfer cancellation and consultation',async t=>{
 assert.equal(process.env.NODE_ENV,'test');const env=loadEnv(),schema='fit84_'+randomUUID().replaceAll('-',''),sql=new pg.Client({connectionString:env.DATABASE_URL});let db,db2,created=false;
 await sql.connect();t.after(async()=>{try{await db?.$disconnect();await db2?.$disconnect();if(created){await sql.query('ROLLBACK');await sql.query('DROP SCHEMA '+schema+' CASCADE');}}finally{await sql.end();}});
 await sql.query('CREATE SCHEMA '+schema);created=true;await sql.query('SET search_path TO '+schema);const dir=new URL('../prisma/migrations/',import.meta.url);
 for(const n of (await readdir(dir,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name).sort())await sql.query(await readFile(new URL(n+'/migration.sql',dir),'utf8'));
 const connect=()=>new PrismaClient({adapter:new PrismaPg(createDatabaseConfig(env,schema),{schema})});db=connect();db2=connect();const crypt=security('ab'.repeat(32));
 const [a,b]=await db.branch.findMany({where:{active:true},orderBy:{code:'asc'},take:2});
 for(const branch of [a,b]){await db.branchHours.deleteMany({where:{branchId:branch.id}});await db.branchHours.createMany({data:Array.from({length:7},(_,i)=>({branchId:branch.id,weekday:i+1,opensAt:new Date('1970-01-01T00:00:00Z'),closesAt:new Date('1970-01-01T23:59:00Z')}))});}
 const doc=await db.legalDocument.create({data:{code:'personal-data-consent',title:'Тест'}}),content='Только тестовые данные';const consent=await db.legalVersion.create({data:{documentId:doc.id,revision:1,content,contentHash:createHash('sha256').update(content).digest('hex'),status:'PUBLISHED',publishedAt:new Date()}});
 const product=await db.product.create({data:{name:'Кольцо',slug:'fitting-test',status:'PUBLISHED',category:{connect:{slug:'rings'}}}});
 const asset=await db.asset.create({data:{objectKey:'site/images/fitting-history-test.webp',mimeType:'image/webp',sizeBytes:12n,checksum:'fitting-test-checksum',access:'PUBLIC'}});
 await db.productMedia.create({data:{productId:product.id,assetId:asset.id,kind:'photo'}});
 const item=()=>db.item.create({data:{sku:randomUUID().toUpperCase(),productId:product.id,branchId:a.id,status:'AT_BRANCH',condition:'NEW',priceKopecks:10000n}});
 const user=async email=>db.user.create({data:{email,emailKey:email,passwordHash:'test',status:'ACTIVE',emailVerifiedAt:new Date(),profile:{create:{}}}});
 const buyer=await issueSession(db,crypt,(await user('buyer@example.test')).id),other=await issueSession(db,crypt,(await user('other@example.test')).id),guest=await issueSession(db,crypt);
 const staff=await db.user.create({data:{email:'owner@example.test',emailKey:'owner@example.test',passwordHash:'test',status:'ACTIVE',employee:{create:{role:'OWNER'}}},include:{employee:true}}),admin=await issueSession(db,crypt,staff.id,'ADMIN');
 const payload=(it,branch=a)=>({operationId:randomUUID(),itemId:it.id,destinationBranchId:branch.id,requestedVisitAt:new Date(Date.now()+3600000).toISOString(),firstName:'Тест',phone:'+79990000001',consentVersionId:consent.id,consent:true});
 const fresh=id=>db.fittingRequest.findUniqueOrThrow({where:{id},include:{reservation:true,item:true,transfers:true}});
 const command=async(row,action,fields={},op=randomUUID())=>adminFittingCommand(db,admin.session,row.id,action,{version:row.version,operationId:op,...fields},crypt,'test');
 const it=await item(),p=payload(it);await assert.rejects(createFitting(db,guest.session,p,crypt,'test'),e=>e.status===401);
 const race=await Promise.allSettled([createFitting(db,buyer.session,p,crypt,'test'),createFitting(db2,other.session,{...p,operationId:randomUUID()},crypt,'test')]);assert.equal(race.filter(x=>x.status==='fulfilled').length,1);const index=race.findIndex(x=>x.status==='fulfilled'),winner=index===0?buyer:other;let row=await fresh(race[index].value.row.id);assert.equal(row.reservation.origin,'FITTING');assert.equal(row.reservation.phase,'PENDING_CONFIRMATION');assert.equal(await db.reservation.count({where:{itemId:it.id,status:'ACTIVE'}}),1);
 await assert.rejects(buyerFitting(db,index===0?other.session:buyer.session,row.id),e=>e.status===404);
 const historical=await db.fittingRequestMedia.findMany({where:{fittingId:row.id}});assert.equal(historical.length,1);assert.equal(historical[0].assetId,asset.id);assert.equal(historical[0].checksum,asset.checksum);
 await db.productMedia.deleteMany({where:{productId:product.id,assetId:asset.id}});
 await assert.rejects(db.asset.update({where:{id:asset.id},data:{state:'DELETING',access:'PRIVATE'}}));
 await assert.rejects(db.asset.update({where:{id:asset.id},data:{checksum:'changed'}}));
 await assert.rejects(db.asset.delete({where:{id:asset.id}}));
 await assert.rejects(db.fittingRequestMedia.delete({where:{id:historical[0].id}}));
 const assignees=await assignmentOptions(db,staff.employee,a.id);assert.ok(assignees.some(e=>e.id===staff.employee.id));
 await assert.rejects(assignmentOptions(db,{id:randomUUID(),role:'MANAGER'},a.id),e=>e.status===403);
 await assert.rejects(db.fittingRequest.update({where:{id:row.id},data:{issue:'Bypass',version:{increment:1}}}));
 assert.equal((await command(row,'issue',{reason:'Проверка комплектации'})).status,200);row=await fresh(row.id);
 const issue=await db.fittingIssue.findFirstOrThrow({where:{fittingId:row.id,resolvedAt:null}});assert.equal(issue.openedById,staff.employee.id);
 await assert.rejects(db.fittingIssue.delete({where:{id:issue.id}}));
 assert.equal((await command(row,'resolve',{reason:'Комплектация подтверждена'})).status,200);row=await fresh(row.id);
 const solved=await db.fittingIssue.findUniqueOrThrow({where:{id:issue.id}});assert.equal(solved.resolution,'Комплектация подтверждена');assert.equal(solved.resolvedById,staff.employee.id);assert.ok(solved.resolvedAt);assert.equal(row.issue,null);
 await assert.rejects(db.fittingIssue.update({where:{id:issue.id},data:{resolution:'Подмена'}}));
 await assert.rejects(db.reservation.update({where:{id:row.reservationId},data:{status:'CANCELLED',releasedAt:new Date()}}));
 const cancel=await db.$transaction(tx=>cancelInTransaction(tx,staff.employee,{reservationId:row.reservationId,operationId:randomUUID()},'test'));assert.equal(cancel.status,409);
 assert.equal((await command(row,'confirm')).status,200);row=await fresh(row.id);assert.equal(row.reservation.phase,'CONFIRMED');
 const originalExpiry=+row.reservation.expiresAt;assert.equal((await command(row,'extend',{hours:1,reason:'Согласовано'})).status,200);row=await fresh(row.id);assert.equal(+row.reservation.expiresAt,originalExpiry+3600000);await assert.rejects(command(row,'extend',{hours:1,reason:'Повтор'}),e=>e.status===409);
 assert.equal((await command(row,'schedule',{scheduledVisitAt:new Date(Date.now()+3600000).toISOString()})).status,200);row=await fresh(row.id);
 assert.equal((await command(row,'check-in')).status,200);row=await fresh(row.id);
 const settings=await db.salesSettings.findUniqueOrThrow({where:{id:1}}),op=randomUUID(),sale={itemId:row.itemId,reservationId:row.reservationId,operationId:op,confirmationCode:reservationCode(crypt,row.reservationId),version:row.item.version,settingsVersion:settings.version,expectedBaseKopecks:'10000',expectedCatalogKopecks:'10000',expectedTotalKopecks:'10000',discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH'};
 const denied=await db.$transaction(tx=>sellInTransaction(tx,staff.employee,{...sale,operationId:randomUUID()},'test',crypt));assert.equal(denied.status,409);
 assert.equal((await command(row,'sale',{sale},op)).status,200);assert.equal((await command(row,'sale',{sale},op)).status,200);row=await fresh(row.id);assert.equal(row.outcome,'PURCHASED');assert.equal(row.item.status,'SOLD');assert.equal(await db.offlineSale.count({where:{itemId:it.id}}),1);
 const saleRow=await db.offlineSale.findUniqueOrThrow({where:{itemId:it.id}});const customer=row.customerId;
 assert.equal((await listAccount(db,customer,'collection',{page:1,limit:20,sort:'newest'},crypt)).total,1);
 const purchase=purchaseDto(await accountPurchase(db,customer,saleRow.id));assert.equal(purchase.source.type,'FITTING');assert.equal(purchase.photos[0].assetId,asset.id);
 const otherCustomer=await db.customerProfile.findFirstOrThrow({where:{id:{not:customer}}});await assert.rejects(accountPurchase(db,otherCustomer.id,saleRow.id),e=>e.status===404);

 const moving=await item();const made=await createFitting(db,winner.session,payload(moving,b),crypt,'test');row=await fresh(made.row.id);await command(row,'confirm');row=await fresh(row.id);await command(row,'transfer',{expectedArrivalAt:new Date(Date.now()+3600000).toISOString()});row=await fresh(row.id);assert.equal(row.transfers.length,1);assert.equal(row.transfers[0].reservationId,row.reservationId);
 // A null employee is not sufficient: the exact buyer cancellation receipt is mandatory.
 const beforeCancel=row.transfers[0];
 for(const context of [null,{kind:'CUSTOMER',fittingId:row.id,customerId:row.customerId,operationId:randomUUID()},{kind:'SYSTEM_EXPIRY',fittingId:row.id}]){
  await assert.rejects(db.$transaction(async tx=>{
   const changed=await tx.transfer.update({where:{id:beforeCancel.id},data:{status:'CANCELLED',cancelledAt:new Date(),version:{increment:1}}});
   if(context)await auditTransfer(tx,changed,null,'test','TRANSFER_CANCEL',beforeCancel,'CUSTOMER_CANCELLED',row.reservation,context);
   await tx.$executeRawUnsafe('SET CONSTRAINTS transfer_audit_guard IMMEDIATE');
  }),/Missing transfer audit event/);
  const unchanged=await fresh(row.id);assert.equal(unchanged.transfers[0].status,'REQUESTED');assert.equal(unchanged.reservation.status,'ACTIVE');
 }
 const cancelOp=randomUUID();const cancelled=await cancelFitting(db,winner.session,row.id,{operationId:cancelOp},crypt,'test');assert.equal(cancelled.status,'CANCELLED');assert.equal(cancelled.transfers[0].status,'CANCELLED');assert.equal(cancelled.reservation.status,'CANCELLED');assert.equal(cancelled.transfers[0].cancelledById,null);
 assert.equal((await cancelFitting(db2,winner.session,row.id,{operationId:cancelOp},crypt,'test')).status,'CANCELLED');
 const cancelAudit=await db.auditEvent.findMany({where:{objectType:'Transfer',objectId:beforeCancel.id,action:'TRANSFER_CANCEL'}});assert.equal(cancelAudit.length,1);assert.equal(cancelAudit[0].actorId,null);assert.deepEqual(cancelAudit[0].changes.cancellationContext,{kind:'CUSTOMER',fittingId:row.id,customerId:row.customerId,operationId:cancelOp});
 // The same verified buyer cancellation must work after confirmation, before dispatch.
 const readyItem=await item();row=await fresh((await createFitting(db,winner.session,payload(readyItem,b),crypt,'test')).row.id);await command(row,'confirm');row=await fresh(row.id);await command(row,'transfer',{expectedArrivalAt:new Date(Date.now()+3600000).toISOString()});row=await fresh(row.id);const readyTransfer=row.transfers[0];assert.equal((await changeTransfer(db,admin.session,readyTransfer.id,'confirm',{operationId:randomUUID(),version:readyTransfer.version},'test',crypt)).status,200);row=await fresh(row.id);assert.equal(row.transfers[0].status,'READY');const readyCancelled=await cancelFitting(db,winner.session,row.id,{operationId:randomUUID()},crypt,'test');assert.equal(readyCancelled.status,'CANCELLED');assert.equal(readyCancelled.reservation.status,'CANCELLED');assert.equal(readyCancelled.transfers[0].status,'CANCELLED');
 const moving2=await item();row=await fresh((await createFitting(db,winner.session,payload(moving2,b),crypt,'test')).row.id);await command(row,'confirm');row=await fresh(row.id);await command(row,'transfer',{expectedArrivalAt:new Date(Date.now()+3600000).toISOString()});row=await fresh(row.id);let tr=row.transfers[0];for(const action of ['confirm','dispatch']){const result=await changeTransfer(db,admin.session,tr.id,action,{operationId:randomUUID(),version:tr.version},'test',crypt);assert.equal(result.status,200);tr=await db.transfer.findUniqueOrThrow({where:{id:tr.id}});}const queued=await cancelFitting(db,winner.session,row.id,{operationId:randomUUID()},crypt,'test');assert.equal(queued.reservation.status,'ACTIVE');assert.ok(queued.cancellationRequestedAt);const receive=await changeTransfer(db,admin.session,tr.id,'receive',{operationId:randomUUID(),version:tr.version,sku:moving2.sku,uin:null,damaged:false},'test',crypt);assert.equal(receive.status,200);row=await fresh(row.id);assert.equal(row.status,'CANCELLED');assert.equal(row.item.branchId,b.id);assert.equal(row.reservation.status,'CANCELLED');
 const damagedItem=await item();row=await fresh((await createFitting(db,winner.session,payload(damagedItem),crypt,'test')).row.id);await command(row,'confirm');row=await fresh(row.id);assert.equal((await command(row,'damage',{reason:'Обнаружено повреждение'})).status,200);row=await fresh(row.id);assert.equal(row.status,'CANCELLED');assert.equal(row.item.status,'INSPECTION');assert.equal(row.reservation.status,'CANCELLED');assert.equal(row.issue,null);const damageIssue=await db.fittingIssue.findFirstOrThrow({where:{fittingId:row.id}});assert.ok(damageIssue.resolvedAt);assert.match(damageIssue.resolution,/INSPECTION/);
 const count=await db.reservation.count(),input={operationId:randomUUID(),firstName:'Тест',phone:'+79990000002',preferredContactMethod:'PHONE',topic:'Консультация',consentVersionId:consent.id,consent:true};const consult=await createConsultation(db,guest.session,input,crypt,'test');assert.equal(consult.status,'NEW');assert.equal((await createConsultation(db2,guest.session,input,crypt,'test')).id,consult.id);assert.equal(await db.reservation.count(),count);
 let c=await db.consultationRequest.findUniqueOrThrow({where:{id:consult.id}});
 const consultationCommand=(action,fields={})=>adminConsultationCommand(db,admin.session,c.id,action,{version:c.version,operationId:randomUUID(),...fields},crypt,'test');
 c=await consultationCommand('assign',{branchId:a.id,employeeId:staff.employee.id});assert.equal(c.assignedBranchId,a.id);assert.equal(c.responsibleEmployeeId,staff.employee.id);
 c=await consultationCommand('start');assert.equal(c.status,'IN_PROGRESS');c=await consultationCommand('wait-customer');assert.equal(c.status,'WAITING_CUSTOMER');c=await consultationCommand('resume');c=await consultationCommand('complete',{reason:'Консультация оказана'});assert.equal(c.status,'COMPLETED');assert.equal(await db.reservation.count(),count);
});
