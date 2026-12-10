import {randomBytes,randomUUID} from 'node:crypto';
import {equal} from '../config/auth.js';
import {reject} from './auth.service.js';
import {accountOwner} from './account-address.service.js';
import {catalogLock} from './checkout.service.js';
import {guestDigest} from './order-access.service.js';
import {MAX_PENDING} from './order-policy.js';
import {inventoryTransaction} from './admin-staff.service.js';
import {itemScope} from './item-policy.js';
const minutes=n=>n*60000;
const transaction=(db,fn)=>db.$transaction(fn,{timeout:20000,maxWait:10000});
import {orderOwnerWhere,liveOrders,makeSaleCode,normalizeSaleCode} from './account-policy.js';
async function verified(tx,session){const customerId=await accountOwner(tx,session,true);const user=await tx.user.findUnique({where:{id:session.userId},select:{email:true,emailVerifiedAt:true,status:true}});if(!user?.emailVerifiedAt||user.status!=='ACTIVE')reject(403);return {customerId,email:user.email.trim().toLowerCase()};}
// Do not reconstruct a changed address from mutable contact information. Old unchanged orders
// are eligible only if the existing audit history contains no contact changes.
async function originalEmail(tx,row){
 if(row.originalClaimEmail)return row.originalClaimEmail;
 const changed=await tx.auditEvent.count({where:{objectType:'Order',objectId:row.id,action:{contains:'CONTACTS'}}});
 return changed?null:row.email?.trim().toLowerCase();
}
async function lockOrder(tx,id){await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;return tx.order.findUnique({where:{id},include:{accountLink:true}});}
async function linkOrder(tx,row,customerId,method){
 if(row.accountLink){if(row.accountLink.customerId!==customerId)reject(404);return;}
 if(row.customerId||!row.guestSessionId)reject(404);
 if(!['COMPLETED','CANCELLED'].includes(row.status)&&await tx.order.count({where:{AND:[orderOwnerWhere(customerId),liveOrders]}})>=MAX_PENDING)reject(409);
 await tx.orderAccountLink.create({data:{orderId:row.id,customerId,proofMethod:method}});
 await tx.orderClaimChallenge.updateMany({where:{orderId:row.id,consumedAt:null},data:{consumedAt:new Date(),secretDigest:'consumed'}});
 await tx.auditEvent.create({data:{objectType:'Order',objectId:row.id,action:'ACCOUNT_LINK_CREATED',changes:{customerId,method}}});
}
export async function claimCookie(db,session,id,secret,security){return transaction(db,async tx=>{
 await catalogLock(tx);const buyer=await verified(tx,session),row=await lockOrder(tx,id);
 if(!row||row.customerId)reject(404);
 if(row.accountLink?.customerId===buyer.customerId)return {id};
 if(row.accountLink||!row.guestSessionId||+row.guestAccessExpiresAt<=Date.now()||!secret||!row.guestAccessDigest||!equal(row.guestAccessDigest,guestDigest(security,id,secret))||await originalEmail(tx,row)!==buyer.email)reject(404);
 await linkOrder(tx,row,buyer.customerId,'COOKIE_EMAIL');return {id};
});}
export async function requestOrderClaim(db,session,number,security){return transaction(db,async tx=>{
 await catalogLock(tx);const buyer=await verified(tx,session),ref=await tx.order.findUnique({where:{number},select:{id:true}});
 if(!ref)return;
 const row=await lockOrder(tx,ref.id);if(!row||row.customerId||row.accountLink||!row.guestSessionId||await originalEmail(tx,row)!==buyer.email)return;
 const now=new Date(),recent=await tx.orderClaimChallenge.findMany({where:{OR:[{customerId:buyer.customerId},{orderId:row.id}],createdAt:{gt:new Date(+now-minutes(60))}},orderBy:{createdAt:'desc'},take:5});
 if(recent.length>=5||recent[0]&&+now-+recent[0].createdAt<60000)return;
 const id=randomUUID(),secret=randomBytes(32).toString('base64url');
 await tx.orderClaimChallenge.updateMany({where:{orderId:row.id,consumedAt:null},data:{consumedAt:now,secretDigest:'consumed'}});
 await tx.orderClaimChallenge.create({data:{id,orderId:row.id,customerId:buyer.customerId,secretDigest:security.digest('order-claim:'+id,secret),expiresAt:new Date(+now+minutes(15))}});
 await tx.outboxMessage.create({data:{kind:'ORDER_ACCOUNT_CLAIM',operationId:id,dedupKey:'order-claim:'+id,payload:security.seal({address:buyer.email,secret,number:row.number})}});
});}
export async function confirmOrderClaim(db,session,number,secret,security){const result=await transaction(db,async tx=>{
 await catalogLock(tx);const buyer=await verified(tx,session),ref=await tx.order.findUnique({where:{number},select:{id:true}});if(!ref)return null;
 const row=await lockOrder(tx,ref.id);if(!row||row.customerId)return null;
 if(row.accountLink)return row.accountLink.customerId===buyer.customerId?{id:row.id}:null;
 if(await originalEmail(tx,row)!==buyer.email)return null;
 const challenge=await tx.orderClaimChallenge.findFirst({where:{orderId:row.id,customerId:buyer.customerId,consumedAt:null,expiresAt:{gt:new Date()},attempts:{lt:5}},orderBy:{createdAt:'desc'}});
 if(!challenge)return null;
 if(!equal(challenge.secretDigest,security.digest('order-claim:'+challenge.id,secret))){await tx.orderClaimChallenge.update({where:{id:challenge.id},data:{attempts:{increment:1}}});return null;}
 await linkOrder(tx,row,buyer.customerId,'EMAIL_TOKEN');return {id:row.id};
 });if(!result)reject(404);return result;}
const ordinary=row=>!row.reservation||row.reservation.origin==='EMPLOYEE';
export async function issueSaleClaim(db,session,id,reason,security){return inventoryTransaction(db,session,async(tx,actor)=>{
 const row=await tx.offlineSale.findFirst({where:{id,...itemScope(actor)},include:{reservation:true,accountLink:true}});
 if(!row||!ordinary(row)||row.accountLink)reject(404);
 await tx.$queryRaw`SELECT id FROM "OfflineSale" WHERE id=${id}::uuid FOR UPDATE`;
 if(await tx.offlineSaleAccountLink.findUnique({where:{saleId:id}}))reject(409);
 // Staff can issue only for a sale they just performed, within the same branch.
 const recent=Date.now()-+row.soldAt<=minutes(30)&&row.employeeId===actor.id;
 if(actor.role==='STAFF'&&!recent)reject(403);
 if(!recent&&!reason?.trim())reject(400);
 const time=new Date(),code=makeSaleCode();
 await tx.offlineSaleClaim.updateMany({where:{saleId:id,consumedAt:null},data:{consumedAt:time}});
 await tx.offlineSaleClaim.create({data:{saleId:id,issuedById:actor.id,secretDigest:security.digest('offline-sale-claim-v1',code),expiresAt:new Date(+time+7*86400000)}});
 await tx.auditEvent.create({data:{objectType:'OfflineSale',objectId:id,actorId:actor.id,branchId:row.branchId,action:'SALE_CLAIM_ISSUED',changes:{historical:!recent,reason:reason||null}}});
 return {code:code.match(/.{5}/g).join('-')};
});}
export async function claimSale(db,session,code,security){return transaction(db,async tx=>{
 await catalogLock(tx);const buyer=await verified(tx,session);const digest=security.digest('offline-sale-claim-v1',normalizeSaleCode(code));
 const ref=await tx.offlineSaleClaim.findUnique({where:{secretDigest:digest}});if(!ref)reject(404);
 await tx.$queryRaw`SELECT id FROM "OfflineSale" WHERE id=${ref.saleId}::uuid FOR UPDATE`;
 const claim=await tx.offlineSaleClaim.findUnique({where:{id:ref.id}}),row=await tx.offlineSale.findUnique({where:{id:ref.saleId},include:{reservation:true,accountLink:true}});
 if(!row||!ordinary(row))reject(404);
 if(row.accountLink)reject(404);
 if(claim.consumedAt||+claim.expiresAt<=Date.now())reject(404);
 await tx.offlineSaleAccountLink.create({data:{saleId:row.id,customerId:buyer.customerId}});
 await tx.offlineSaleClaim.updateMany({where:{saleId:row.id,consumedAt:null},data:{consumedAt:new Date()}});
 await tx.auditEvent.create({data:{objectType:'OfflineSale',objectId:row.id,action:'SALE_ACCOUNT_LINK_CREATED',changes:{customerId:buyer.customerId}}});return {id:row.id};
});}
