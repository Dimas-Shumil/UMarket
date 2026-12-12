import {expect,staff,adminGet,adminPost,readItem,randomUUID,assertOrder,publicStock} from './trade.mjs';
import {confirmOrder,orderAction,pickupCodeFromUI} from './orders.mjs';
export async function completePickup(f,qa,row,{beforeComplete}={}){
 await staff(f.browser,qa,'OWNER',async c=>{
  await confirmOrder(c,row);
  await orderAction(c,row,'start-processing');
  await orderAction(c,row,'ready-for-pickup');
  if(beforeComplete)await beforeComplete();
  const code=await pickupCodeFromUI(f.page,row);
  await orderAction(c,row,'complete',{confirmationCode:code,expectedTotalKopecks:qa.items.reduce((n,i)=>n+BigInt(i.priceKopecks),0n).toString(),paymentMethod:'CASH',paymentReceived:true});
 });
 await assertOrder(qa,row,'COMPLETED','COMPLETED');
 for(const i of qa.items)await publicStock(f.page.context(),i,false);
}
export const reserve=(c,qa,i)=>adminPost(c,'/reservations',{itemId:i.id,operationId:randomUUID(),purpose:'PURCHASE',customerName:'QA',customerPhone:qa.phone},201);
export async function sell(c,qa,i,reservation){
 const settings=await adminGet(c,'/settings/sales');
 const result=await adminPost(c,'/sales',{itemId:i.id,operationId:randomUUID(),version:(await readItem(qa,i)).version,settingsVersion:settings.version,expectedBaseKopecks:i.priceKopecks,expectedCatalogKopecks:i.priceKopecks,expectedTotalKopecks:i.priceKopecks,discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH',...(reservation&&{reservationId:reservation.id,confirmationCode:reservation.confirmationCode})},201);
 expect((await readItem(qa,i)).status).toBe('SOLD');return result;
}
