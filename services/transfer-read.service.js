import { accessibleBranches } from '../middleware/roles.js';
import { reject } from './auth.service.js';
import { tradeItem } from './trade-read.service.js';
import { transferDto, roleAllows, canCommand, openTransfer, noOpenTransfer } from './transfer-policy.js';
import { branchSide } from './transfer.service.js';
import { canReleaseReservation } from './reservation-policy.js';
const employee={id:true,firstName:true,lastName:true};
const branch={id:true,name:true,active:true};
const media={where:{kind:'photo',asset:{state:'READY'}},orderBy:[{position:'asc'},{id:'asc'}],include:{asset:true}};
const itemInclude={product:{include:{media}},media,branch:true,stones:true};
const include={fittingRequest:{select:{id:true,number:true,cancellationRequestedAt:true,issue:true}},orderItem:{select:{orderId:true,order:{select:{number:true,reserveUntil:true}}}},orderLogistics:{select:{cancellationRequestedAt:true}},item:{include:itemInclude},sourceBranch:{select:branch},destinationBranch:{select:branch},createdBy:{select:employee},confirmedBy:{select:employee},dispatchedBy:{select:employee},receivedBy:{select:employee},cancelledBy:{select:employee},returnBy:{select:employee},reservation:{select:{id:true,status:true,purpose:true,paymentState:true,reservedPriceKopecks:true,expiresAt:true}}};
export const transferScope=actor=>actor.role==='OWNER'?{}:{OR:[{sourceBranch:accessibleBranches(actor)},{destinationBranch:accessibleBranches(actor)}]};
const searchItem=q=>({OR:[{sku:{contains:q,mode:'insensitive'}},{uin:{contains:q,mode:'insensitive'}},{product:{name:{contains:q,mode:'insensitive'}}}]});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const itemView=(item,prefix)=>{const v=tradeItem(item);if(v.photo?.startsWith('/api/admin/'))v.photo=prefix+v.photo.split('/trade-photo/')[1];return v;};
const view=async(tx,row,actor)=>{
  const side=await branchSide(tx,actor,row.sourceBranchId,row.destinationBranchId);
  const commands=['confirm','dispatch','receive','cancel','return','receive-return','issue','resolve-issue','reschedule'].filter(c=>roleAllows(actor.role,side,c)&&canCommand(row,c)&&(!row.orderLogistics||!['confirm','dispatch'].includes(c)||(!row.orderLogistics.cancellationRequestedAt&&+row.orderItem.order.reserveUntil>Date.now()))&&(!row.fittingRequest||!['confirm','dispatch'].includes(c)||(!row.fittingRequest.cancellationRequestedAt&&!row.fittingRequest.issue&&+row.reservation?.expiresAt>Date.now()))&&(!['confirm','dispatch'].includes(c)||row.reservation?.status!=='ACTIVE'||canReleaseReservation(row.reservation.paymentState)));
  const {item,reservation,orderItem,orderLogistics,fittingRequest,...data}=row;
  // The receiving branch sees the operational hold, never customer identity or the protected code.
  return transferDto({...data,fitting:fittingRequest?{id:fittingRequest.id,number:fittingRequest.number}:null,order:orderItem?{id:orderItem.orderId,number:orderItem.order.number}:null,item:itemView(item,`/api/admin/transfers/${row.id}/photo/`),reservation,commands,overdue:canCommand(row,'reschedule')&&+row.expectedArrivalAt<Date.now()});
};
export async function listTransfers(db,actor,{q,sourceBranchId,destinationBranchId,status,purpose,from,to,page,limit}){
  const where={AND:[transferScope(actor),...(q?[{OR:[{item:searchItem(q)},...(uuid.test(q)?[{id:q.toLowerCase()}]:[])]}]:[])],...(sourceBranchId&&{sourceBranchId}),...(destinationBranchId&&{destinationBranchId}),...(status&&{status}),...(purpose&&{purpose}),...(from||to?{createdAt:{...(from&&{gte:new Date(from)}),...(to&&{lt:new Date(to)})}}:{})};
  return db.$transaction(async tx=>{
    const [total,rows,counts,overdue]=await Promise.all([tx.transfer.count({where}),tx.transfer.findMany({where,include,orderBy:[{createdAt:'desc'},{id:'desc'}],skip:(page-1)*limit,take:limit}),tx.transfer.groupBy({by:['status'],where:transferScope(actor),_count:{_all:true}}),tx.transfer.count({where:{...transferScope(actor),...openTransfer,expectedArrivalAt:{lt:new Date()}}})]);
    return {total,page,limit,rows:await Promise.all(rows.map(r=>view(tx,r,actor))),counts:Object.fromEntries(counts.map(x=>[x.status,x._count._all])),overdue};
  },{isolationLevel:'RepeatableRead'});
}
export async function transferDetail(db,actor,id){const r=await db.transfer.findFirst({where:{id,...transferScope(actor)},include});if(!r)reject(404);return view(db,r,actor);}
export async function transferHistory(db,actor,id,{page,limit}){
  if(!await db.transfer.findFirst({where:{id,...transferScope(actor)},select:{id:true}}))reject(404);
  const where={objectType:'Transfer',objectId:id};
  const [total,rows]=await db.$transaction([db.auditEvent.count({where}),db.auditEvent.findMany({where,select:{id:true,action:true,occurredAt:true,actor:{select:employee},changes:true},orderBy:[{occurredAt:'desc'},{id:'desc'}],skip:(page-1)*limit,take:limit})]);return {total,page,limit,rows};
}
export async function transferBranches(db,actor){
  if(actor.role!=='OWNER'&&!await db.branch.count({where:accessibleBranches(actor)}))reject(403);
  return db.branch.findMany({where:{active:true},select:branch,orderBy:[{name:'asc'},{id:'asc'}]});
}
// Global cross-branch search is deliberately limited to free stock; reserved stock is visible only to its own elevated staff.
export async function candidateWhere(db,actor){
  if(actor.role!=='OWNER'&&!await db.branch.count({where:accessibleBranches(actor)}))reject(403);
  return {status:'AT_BRANCH',branch:{active:true},product:{status:{not:'ARCHIVED'}},...noOpenTransfer,OR:[{reservations:{none:{status:'ACTIVE'}}},...(actor.role==='STAFF'?[]:[{branch:accessibleBranches(actor),reservations:{some:{origin:'EMPLOYEE',status:'ACTIVE',expiresAt:{gt:new Date()},paymentState:{in:['NOT_STARTED','CONFIRMED_UNPAID']}}}}])]};
}
export async function transferCandidates(db,actor,{q,sourceBranchId,page,limit}){
  const where={AND:[await candidateWhere(db,actor),...(q?[searchItem(q)]:[])],...(sourceBranchId&&{branchId:sourceBranchId})};
  const [total,rows]=await db.$transaction([db.item.count({where}),db.item.findMany({where,include:{...itemInclude,reservations:{where:{status:'ACTIVE'},select:{id:true,purpose:true}}},orderBy:[{sku:'asc'},{id:'asc'}],skip:(page-1)*limit,take:limit})]);
  return {total,page,limit,rows:rows.map(i=>({...itemView(i,`/api/admin/transfer-candidates/${i.id}/photo/`),reservation:i.reservations[0]??null}))};
}
