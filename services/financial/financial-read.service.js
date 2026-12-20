import {jsonSafe} from './financial-policy.js';
import {reject} from '../auth.service.js';
export function authorizeFinance(actor){if(!['OWNER','MANAGER'].includes(actor?.role))reject(403);}
export async function financeRead(db,actor,q){
 authorizeFinance(actor);
 const owner=actor.role==='OWNER', branch=q.branchId??null, from=q.from??null,to=q.to??null, provider=q.provider??null, kind=q.kind??null,status=q.status??null;
 return db.$transaction(async tx=>{
  // Scope allocations before aggregates, never expose other branch totals or shared delivery.
  if(branch&&!owner&&!await tx.employeeBranch.count({where:{employeeId:actor.id,branchId:branch,branch:{active:true}}}))reject(403);
  const scope=await tx.$queryRaw`
   SELECT currency,mode,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='PAYMENT' AND confirmed),0)::text AS paid,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='REFUND' AND confirmed),0)::text AS returned,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='REFUND' AND status NOT IN ('SUCCEEDED','CANCELLED')),0)::text AS reserved,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='PAYMENT' AND NOT confirmed AND status<>'CANCELLED'),0)::text AS unconfirmed,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='REFUND' AND status='SUCCEEDED' AND NOT confirmed),0)::text AS "unconfirmedRefund",
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='PAYMENT' AND confirmed AND "branchId" IS NULL),0)::text AS delivery,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='PAYMENT' AND confirmed AND "branchId" IS NOT NULL),0)::text AS items,
   COALESCE(sum("amountKopecks") FILTER(WHERE kind='PAYMENT' AND confirmed AND fulfilled),0)::text AS fulfilled
   FROM "FinancialLedgerLine" l WHERE mode=${q.mode} AND (${provider}::text IS NULL OR provider=${provider})
   AND (${branch}::uuid IS NULL OR l."branchId"=${branch}::uuid)
   AND (${owner} OR EXISTS(SELECT 1 FROM "EmployeeBranch" a JOIN "Branch" b ON b.id=a."branchId" AND b.active WHERE a."employeeId"=${actor.id}::uuid AND a."branchId"=l."branchId"))
   AND (${from}::timestamptz IS NULL OR time>=${from}::timestamptz) AND (${to}::timestamptz IS NULL OR time<${to}::timestamptz)
   GROUP BY currency,mode ORDER BY currency`;
  const rows=await tx.$queryRaw`
   SELECT id,"paymentId","orderId",provider,mode,kind,status,currency,confirmed,time,sum("amountKopecks")::text AS "amountKopecks"
   FROM "FinancialLedgerLine" l WHERE mode=${q.mode} AND (${provider}::text IS NULL OR provider=${provider})
   AND (${branch}::uuid IS NULL OR l."branchId"=${branch}::uuid)
   AND (${owner} OR EXISTS(SELECT 1 FROM "EmployeeBranch" a JOIN "Branch" b ON b.id=a."branchId" AND b.active WHERE a."employeeId"=${actor.id}::uuid AND a."branchId"=l."branchId"))
   AND (${from}::timestamptz IS NULL OR time>=${from}::timestamptz) AND (${to}::timestamptz IS NULL OR time<${to}::timestamptz)
   AND (${kind}::text IS NULL OR kind=${kind}) AND (${status}::text IS NULL OR status=${status})
   GROUP BY id,"paymentId","orderId",provider,mode,kind,status,currency,confirmed,time
   ORDER BY time DESC,id DESC LIMIT ${q.limit+1} OFFSET ${(q.page-1)*q.limit}`;
  return jsonSafe({scope:owner&&!branch?'ALL':'ALLOCATIONS',totals:scope.map(x=>({...x,net:String(BigInt(x.paid)-BigInt(x.returned))})),rows:rows.slice(0,q.limit),hasMore:rows.length>q.limit,page:q.page});
 },{isolationLevel:'RepeatableRead'});
}
export async function financeHistory(db,actor,q){
 if(actor.role!=='OWNER')reject(403);
 return jsonSafe(await db.$queryRaw`
 SELECT d.id,d."paymentId",d.code,e.status,e.version,e."createdAt",e."employeeId",e."runId",e.comment
 FROM "FinancialDiscrepancy" d JOIN LATERAL
 (SELECT * FROM "FinancialDiscrepancyEvent" WHERE "discrepancyId"=d.id ORDER BY version DESC LIMIT 1) e ON true
 WHERE (${q.paymentId??null}::uuid IS NULL OR d."paymentId"=${q.paymentId??null}::uuid)
 AND (${q.history===true} OR e.status<>'RESOLVED')
 ORDER BY e."createdAt" DESC,d.id LIMIT ${q.limit} OFFSET ${(q.page-1)*q.limit}`);
}
export async function financeAuditHistory(db,actor,q){
 if(actor.role!=='OWNER')reject(403);
 const runs=await db.financialReconciliationRun.findMany({where:q.paymentId?{paymentId:q.paymentId}:{},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:(q.page-1)*q.limit,take:q.limit,select:{id:true,paymentId:true,employeeId:true,createdAt:true,sourceVersion:true,sourceVersions:true,event:true}});
 const events=await db.financialDiscrepancyEvent.findMany({where:q.paymentId?{discrepancy:{paymentId:q.paymentId}}:{},orderBy:[{createdAt:'desc'},{id:'desc'}],skip:(q.page-1)*q.limit,take:q.limit,include:{discrepancy:{select:{paymentId:true,code:true}}}});
 return jsonSafe({runs,events});
}
