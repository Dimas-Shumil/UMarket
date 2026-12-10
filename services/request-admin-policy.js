import {reject} from './auth.service.js';
import {branchSide} from './transfer.service.js';
export const employeeLabel=e=>[e.lastName,e.firstName].filter(Boolean).join(' ')||e.user.email;
export const employeeSelect={id:true,firstName:true,lastName:true,role:true,user:{select:{email:true}}};
export async function assignmentOptions(db,actor,branchId){
 if(await branchSide(db,actor,branchId,branchId)==='none')reject(403);
 if(!await db.branch.findFirst({where:{id:branchId,active:true},select:{id:true}}))reject(404);
 const rows=await db.employee.findMany({where:{active:true,deletedAt:null,user:{status:'ACTIVE'},OR:[{role:'OWNER'},{assignments:{some:{branchId}}}]},select:employeeSelect,orderBy:[{lastName:'asc'},{firstName:'asc'},{id:'asc'}]});
 return rows.map(e=>({id:e.id,label:employeeLabel(e),role:e.role}));
}
export {requestDateFilter,fittingExtraFilters} from './fitting-policy.js';
