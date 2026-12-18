import {assertRefundQa} from '../../config/refund.js';
import {assertYooKassaQaDatabase} from '../../config/payment.js';
import {inventoryTransaction} from '../admin-staff.service.js';
import {reject} from '../auth.service.js';
import {syncYooKassaRefund} from '../refund.service.js';
// Explicit QA tick only. No timer, real network transport or server bootstrap.
export async function tickRefundSync(db,session,adapter,env=process.env){
 const jobs=await inventoryTransaction(db,session,async(tx,actor)=>{
  await assertRefundQa(tx,env);await assertYooKassaQaDatabase(tx,env);if(actor.role!=='OWNER')reject(403);
  const time=new Date();
  return tx.refundSyncJob.findMany({where:{reviewRequired:false,nextAttemptAt:{lte:time},OR:[{leaseUntil:null},{leaseUntil:{lte:time}}],refund:{payment:{provider:'YOOKASSA',providerTest:true}}},orderBy:{nextAttemptAt:'asc'},take:10,select:{refundId:true,refund:{select:{payment:{select:{orderId:true}}}}}});
 });
 const states=[];
 for(const job of jobs){
  // Separate transactions; never issue parallel queries on one pg client.
  try{const result=await syncYooKassaRefund(db,session,job.refund.payment.orderId,job.refundId,adapter,env);states.push({id:job.refundId,status:result.result.status});}
  catch{states.push({id:job.refundId,status:'REVIEW_REQUIRED'});}
 }
 return states;
}
