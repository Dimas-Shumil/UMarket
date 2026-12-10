import { equal } from '../config/auth.js';
import { reject } from './auth.service.js';
import { GUEST_MS } from './order-policy.js';
export const guestSecret=(security,id)=>security.digest('order-guest-secret-v1',id);
export const guestDigest=(security,id,secret)=>security.digest('order-guest-proof-v1',id+':'+secret);
export const guestCookieName=(id,production)=>(production?'__Secure-':'')+'um_order_'+id.replaceAll('-','');
export function guestCookie(req,id,production){const name=guestCookieName(id,production)+'=';return (req.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name))?.slice(name.length);}
export function issueGuestCookie(res,row,security,production){
  if(row.accountLink||!row.guestAccessExpiresAt||+row.guestAccessExpiresAt<=Date.now())return;
  res.cookie(guestCookieName(row.id,production),guestSecret(security,row.id),{httpOnly:true,secure:production,sameSite:'lax',path:'/api/orders/'+row.id,maxAge:Math.min(GUEST_MS,+row.guestAccessExpiresAt-Date.now())});
}
export async function checkOrderAccess(tx,row,session,secret,security){
  if(!row)reject(404);
  const linked=await tx.orderAccountLink.findUnique({where:{orderId:row.id},select:{customerId:true}});
  if(linked){if(session?.userId&&await tx.customerProfile.findFirst({where:{id:linked.customerId,userId:session.userId},select:{id:true}}))return;reject(404);}
  if(row.customerId&&session?.userId){const profile=await tx.customerProfile.findUnique({where:{userId:session.userId},select:{id:true}});if(profile?.id===row.customerId)return;}
  if(row.guestSessionId&&session?.id===row.guestSessionId&&!session.userId)return;
  if(row.guestSessionId&&row.guestAccessExpiresAt>new Date()&&/^[a-f0-9]{64}$/.test(secret||'')&&equal(row.guestAccessDigest,guestDigest(security,row.id,secret)))return;
  reject(404);
}

export const pickupCode=(security,id)=>security.digest('order-pickup-code-v1',id).slice(0,16).toUpperCase();
