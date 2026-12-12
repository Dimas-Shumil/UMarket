import {tradeTest,expect,adminGet,uiLogin,fresh,readItem,publicStock,assertOrder,transferCommand,later} from '../helpers/trade.mjs';
import {checkout,confirmOrder,orderAction,pickupCodeFromUI,buyerView} from '../helpers/orders.mjs';
import {tradeMail} from '../helpers/trade-mail.mjs';

async function pickup({page,browser},qa,{payment,branch,remote=false}){
 const {row}=await checkout(page,qa,{payment,branch});
 await tradeMail(qa,row,'ORDER_CREATED',{staff:true});
 await fresh(browser,async c=>{
  const admin=await c.newPage();
  await uiLogin(admin,qa.staff('OWNER'),'ADMIN');
  await confirmOrder(c,row);
  await tradeMail(qa,row,'ORDER_CONFIRMED');
  if(remote){
   await orderAction(c,row,'start-processing',{},409);
   await orderAction(c,row,'logistics/plan',{mode:'PICKUP',branchId:qa.branches[branch],expectedArrivalAt:later()});
   const t=(await adminGet(c,'/orders/'+row.id)).transfers[0];
   const before=await assertOrder(qa,row,'CONFIRMED','ACTIVE');
   await transferCommand(c,t.id,'confirm');
   await transferCommand(c,t.id,'dispatch');
   expect((await readItem(qa,qa.items[0])).status).toBe('IN_TRANSIT');
   await publicStock(page.context(),qa.items[0],false);
   await transferCommand(c,t.id,'receive',{sku:qa.items[0].sku,uin:null,damaged:false});
   const after=await assertOrder(qa,row,'CONFIRMED','ACTIVE');
   expect(after.lines[0].reservationId===before.lines[0].reservationId).toBe(true);
   expect(after.lines[0].branchId===qa.branches[branch]).toBe(true);
  }
  await admin.goto('/admin/orders/'+row.id);
  const root=admin.locator('#orders-content');
  await expect(root).toContainText(row.number);
  const operations=root.locator('section.panel').filter({has:admin.getByRole('heading',{name:'Доступные операции',exact:true})});
  const start=operations.getByRole('button',{name:'Начать подготовку',exact:true});
  const ready=operations.getByRole('button',{name:'Готов к выдаче',exact:true});
  let response=admin.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/start-processing')&&r.request().method()==='POST');
  await start.click();
  expect((await response).status()).toBe(200);
  await expect(ready).toBeVisible();
  admin.once('dialog',d=>d.accept());
  response=admin.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/ready-for-pickup')&&r.request().method()==='POST');
  await ready.click();
  expect((await response).status()).toBe(200);
  const saleForm=operations.locator('form').filter({has:admin.getByRole('button',{name:'Зафиксировать продажу всего заказа',exact:true})});
  await expect(saleForm).toBeVisible();
  await tradeMail(qa,row,'ORDER_READY_FOR_PICKUP');
  const code=await pickupCodeFromUI(page,row);
  const amount=qa.items[0].priceKopecks;
  await orderAction(c,row,'complete',{confirmationCode:code==='0000000000000000'?'1111111111111111':'0000000000000000',expectedTotalKopecks:amount,paymentMethod:payment==='cash'?'CASH':'CARD',paymentReceived:true},409);
  await admin.reload();
  await saleForm.getByLabel('Код получения',{exact:true}).fill(code);
  await saleForm.getByLabel(/Фактическая оплата .* получена/).check();
  admin.once('dialog',d=>d.accept());
  response=admin.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/complete')&&r.request().method()==='POST');
  await saleForm.getByRole('button',{name:'Зафиксировать продажу всего заказа',exact:true}).click();
  const res=await response;
  expect(res.status()).toBe(200);
  const body=res.request().postDataJSON();
  await orderAction(c,row,'complete',{confirmationCode:body.confirmationCode,expectedTotalKopecks:body.expectedTotalKopecks,paymentMethod:body.paymentMethod,paymentReceived:true},200,body.operationId,body.version);
  await orderAction(c,row,'complete',{confirmationCode:code,expectedTotalKopecks:amount,paymentMethod:body.paymentMethod,paymentReceived:true},409);
 });
 await assertOrder(qa,row,'COMPLETED','COMPLETED');
 await publicStock(page.context(),qa.items[0],false);
 await buyerView(page,row);
 // The status appears both in the completion heading and in order details.
 await expect(page.locator('[data-checkout-complete]').getByRole('heading',{name:'Заказ получен',exact:true,level:2})).toBeVisible();
}
tradeTest('cash','T08: browser pickup with cash, real code and idempotent sale',async(f,qa)=>pickup(f,qa,{payment:'cash',branch:'A'}));
tradeTest('card','T09: browser pickup with card payment recorded on collection',async(f,qa)=>pickup(f,qa,{payment:'card-pickup',branch:'B'}));
tradeTest('remote','T10: pickup after actual interbranch movement, original reservation preserved',async(f,qa)=>pickup(f,qa,{payment:'cash',branch:'A',remote:true}));
