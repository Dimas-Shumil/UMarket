import {z} from 'zod';
import {parse} from './admin-reservations.routes.js';
import {reject} from '../services/auth.service.js';
import {financeRead,financeHistory,financeAuditHistory} from '../services/financial/financial-read.service.js';
import {inspectLocal,recordCheck,reviewIssue} from '../services/financial/financial-reconciliation.service.js';
import {monitorFinance} from '../services/financial/financial-monitoring.service.js';
import {financialQa} from '../config/financial.js';
const paging={page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(100).default(30)};
const filters=z.strictObject({...paging,mode:z.enum(['TEST','LIVE','UNKNOWN']).default('TEST'),branchId:z.uuid().optional(),from:z.iso.datetime().optional(),to:z.iso.datetime().optional(),provider:z.enum(['FAKE','YOOKASSA']).optional(),kind:z.enum(['PAYMENT','REFUND']).optional(),status:z.enum(['CREATED','SUBMITTING','PENDING','UNKNOWN','SUCCEEDED','CANCELLED']).optional()}).refine(q=>!q.from||!q.to||q.from<q.to);
const auditQuery=z.strictObject({...paging,paymentId:z.uuid().optional()});
export function attachFinancial(api,db,guard,env){
 const auth=guard.requireEmployee,csrf=guard.requireCsrf,owner=(req,_res,next)=>{if(req.employee.role!=='OWNER')reject(403);next();};
 api.get('/finances',auth,async(req,res)=>res.json({...await financeRead(db,req.employee,parse(filters,req.query)),qa:financialQa(env)&&req.employee.role==='OWNER'}));
 api.get('/finances/problems',auth,owner,async(req,res)=>res.json(await financeHistory(db,req.employee,parse(auditQuery,req.query))));
 api.get('/finances/history',auth,owner,async(req,res)=>res.json(await financeAuditHistory(db,req.employee,parse(auditQuery,req.query))));
 api.get('/finances/monitor',auth,owner,async(req,res)=>res.json(await monitorFinance(db,parse(z.strictObject(paging),req.query))));
 api.get('/finances/payments/:id',auth,owner,async(req,res)=>res.json(await inspectLocal(db,parse(z.uuid(),req.params.id))));
 api.post('/finances/reconcile',auth,owner,csrf,async(req,res)=>res.json(await recordCheck(db,req.adminSession,env,parse(z.strictObject({paymentId:z.uuid(),operationId:z.uuid()}),req.body))));
 api.post('/finances/problems/:id/review',auth,owner,csrf,async(req,res)=>res.json(await reviewIssue(db,req.adminSession,env,{id:parse(z.uuid(),req.params.id),...parse(z.strictObject({operationId:z.uuid(),version:z.number().int().positive(),status:z.enum(['ACKNOWLEDGED','REVIEW_REQUIRED']),comment:z.string().trim().min(1).max(300).optional()}),req.body)})));
}
