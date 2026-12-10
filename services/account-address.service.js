import { reject } from './auth.service.js';
import { lockedSession, owner } from './shopping.service.js';
export const addressSelect={id:true,label:true,recipient:true,region:true,city:true,street:true,house:true,apartment:true,postal:true,isDefault:true};
export async function accountOwner(db,session,lock=false){
 if(!session?.userId)reject(401);
 const fresh=lock?await lockedSession(db,session.id):session;
 if(!fresh.userId)reject(401);
 return (await owner(db,fresh,lock)).customerId;
}
export const addresses=(db,customerId)=>db.address.findMany({where:{customerId},select:addressSelect,orderBy:[{isDefault:'desc'},{id:'asc'}]});
export async function changeAddress(db,session,action,id,data){return db.$transaction(async tx=>{
 const customerId=await accountOwner(tx,session,true),where={id,customerId};
 if(action==='create'){
  const count=await tx.address.count({where:{customerId}});if(count>=50)reject(409);
  return tx.address.create({data:{...data,customerId,isDefault:count===0},select:addressSelect});
 }
 const row=await tx.address.findFirst({where,select:addressSelect});if(!row)reject(404);
 if(action==='edit')return tx.address.update({where:{id},data,select:addressSelect});
 if(action==='delete'){
  await tx.address.delete({where:{id}});
  if(row.isDefault){const next=await tx.address.findFirst({where:{customerId},orderBy:{id:'asc'},select:{id:true}});if(next)await tx.address.update({where:{id:next.id},data:{isDefault:true}});}
 }else if(action==='default'){
  await tx.address.updateMany({where:{customerId,isDefault:true},data:{isDefault:false}});
  return tx.address.update({where:{id},data:{isDefault:true},select:addressSelect});
 }else reject(400);
});}
