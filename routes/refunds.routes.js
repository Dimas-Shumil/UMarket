import {createRefund,advanceFakeRefund} from '../services/refund.service.js';
import {parse,uuid,respond} from './admin-reservations.routes.js';
export function attachRefunds(api,db,guard,env){
 const auth=guard.requireEmployee,csrf=guard.requireCsrf,id=req=>parse(uuid,req.params.id);
 api.post('/orders/:id/refunds',auth,csrf,async(req,res)=>respond(res,()=>createRefund(db,req.adminSession,id(req),req.body,req.id,env)));
 api.post('/orders/:id/refunds/:refundId/advance',auth,csrf,async(req,res)=>respond(res,()=>advanceFakeRefund(db,req.adminSession,id(req),parse(uuid,req.params.refundId),req.body,req.id,env)));
}
