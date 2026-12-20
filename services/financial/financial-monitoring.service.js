import {jsonSafe} from './financial-policy.js';
export async function monitorFinance(db,{limit=50,page=1}={}){
 // Queue status is observational and does not acquire or resume a lease.
 return jsonSafe(await db.$queryRaw`
 WITH jobs AS (
 SELECT 'PAYMENT' AS kind,"paymentId" AS id,status,"nextAttemptAt","leaseUntil", "manualReviewRequired" AS review FROM "PaymentSyncJob"
 UNION ALL SELECT 'WEBHOOK',id,status,"nextAttemptAt","leaseUntil",status='MANUAL_REVIEW' FROM "PaymentWebhookInbox"
 UNION ALL SELECT 'REFUND',"refundId",CASE WHEN "reviewRequired" THEN 'MANUAL_REVIEW' ELSE 'PENDING' END,"nextAttemptAt","leaseUntil","reviewRequired" FROM "RefundSyncJob"
 UNION ALL SELECT 'PAYMENT_STATE',p.id,p.status::text,p."updatedAt",NULL::timestamptz,p.status='UNKNOWN' FROM "Payment" p WHERE p.status IN ('SUBMITTING','PENDING','UNKNOWN') AND NOT EXISTS(SELECT 1 FROM "PaymentSyncJob" j WHERE j."paymentId"=p.id)
 UNION ALL SELECT 'FISCAL',"operationId",status,"nextAttemptAt","leaseUntil",status='MANUAL_REVIEW' FROM "FiscalSyncJob"
 )
 SELECT kind,id,status,review,"nextAttemptAt","leaseUntil",
  ("leaseUntil" IS NOT NULL AND "leaseUntil"<=now()) AS "expiredLease",
  (status NOT IN ('DONE','MANUAL_REVIEW') AND "nextAttemptAt"<now()-interval '5 minutes') AS overdue
 FROM jobs WHERE review OR status NOT IN ('DONE') ORDER BY "nextAttemptAt",id LIMIT ${limit} OFFSET ${(page-1)*limit}`);
}
