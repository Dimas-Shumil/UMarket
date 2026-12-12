import {expect,randomUUID,http,adminGet,adminPost,cart,uiAdd,assertOrder,publicStock} from './trade.mjs';
const address={region:'QA Регион',city:'QA Город',postal:'000000',street:'QA Улица',house:'1',apartment:'',deliveryComment:''};
export async function fillCheckout(page,qa,{guest=true,branch=qa.items[0].branch,payment='cash',deliveryMode}={}){await page.goto('/checkout');await expect(page.locator('#checkout-form')).toBeVisible();await page.locator('#firstName').fill('QA');await page.locator('#lastName').fill('Test');await page.locator('#phone').fill(qa.phone);await page.locator('#email').fill(guest?qa.guestEmail:qa.email);if(deliveryMode){await page.locator('input[name=method][value=delivery]').check();await page.locator('#deliveryMode').selectOption(deliveryMode);for(const k of ['region','city','postal','street','house'])await page.locator('#'+k).fill(address[k]);}else await page.locator('#branch').selectOption(qa.slug(branch));await page.locator('#paymentMethod').selectOption(payment);await page.locator('#consent').check();}
// Animated action buttons have two text layers; the second is aria-hidden.
async function checkoutStep(stage,fn){try{return await fn();}catch(cause){throw new Error(`QA_CHECKOUT ${stage}`,{cause});}}
async function submitRequest(page,button,path,stage,expected){
 const [r]=await checkoutStep(stage,()=>Promise.all([
  page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='POST',{timeout:15000}),
  button.click({timeout:15000}),
 ]));
 if(r.status()!==expected)throw new Error(`QA_HTTP ${stage} expected=${expected} actual=${r.status()}`);
 return r;
}
export async function uiQuote(page){
 const button=page.locator('[data-submit-host] button');
 await checkoutStep('QUOTE_READY',async()=>{await expect(button).toBeVisible();await expect(button).toBeEnabled();await expect(button).toHaveAccessibleName('Проверить заказ');});
 const r=await submitRequest(page,button,'/api/checkout/quote','CHECKOUT_QUOTE',200);
 await checkoutStep('QUOTE_CONFIRM_LABEL',async()=>{await expect(button).toHaveAccessibleName('Подтвердить и оформить');await expect(button).toBeEnabled();});
 return r.json();
}
export async function uiSubmit(page,qa){
 const button=page.locator('[data-submit-host] button');
 await checkoutStep('SUBMIT_READY',async()=>{await expect(button).toHaveAccessibleName('Подтвердить и оформить');await expect(button).toBeEnabled();});
 const r=await submitRequest(page,button,'/api/orders','CHECKOUT_SUBMIT',201);
 const row=await r.json();
 await checkoutStep('ORDER_RENDERED',()=>expect(page.locator('[data-checkout]')).toContainText(row.number));
 await assertOrder(qa,row,'PENDING_CONFIRMATION','ACTIVE');return {row,body:r.request().postDataJSON()};
}
export async function checkout(page,qa,options={}){for(const item of qa.items)await uiAdd(page,item);await fillCheckout(page,qa,options);const q=await uiQuote(page);expect(q.itemsTotalKopecks).toBe(qa.items.reduce((s,i)=>s+BigInt(i.priceKopecks),0n).toString());return uiSubmit(page,qa);}
export async function quoteInput(context,qa,{branch=qa.items[0].branch,deliveryMode,payment='CASH',guest=true}={}){const snapshot=await cart(context),fulfillment={lineIds:snapshot.cart.map(l=>l.id).sort(),fulfillmentMethod:deliveryMode?'SHIPPING':'PICKUP',...(deliveryMode?{deliveryMode}:{pickupBranch:qa.slug(branch)})};const q=await http(context,'/checkout/quote',{method:'POST',body:fulfillment});return {...fulfillment,operationId:randomUUID(),quote:q.quote,firstName:'QA',lastName:'Test',phone:qa.phone,email:guest?qa.guestEmail:qa.email,paymentMethod:payment,consentVersionId:qa.consentId,consent:true,...(deliveryMode&&{deliveryAddress:address})};}
export async function orderAction(context,row,action,extra={},status=200,operationId=randomUUID(),version){const current=await adminGet(context,'/orders/'+row.id);return adminPost(context,`/orders/${row.id}/${action}`,{operationId,version:version??current.version,...extra},status);}
export async function confirmOrder(context,row){for(const l of row.items)await orderAction(context,row,`items/${l.id}/confirm`);return adminGet(context,'/orders/'+row.id);}
export async function buyerView(page,row){await page.goto('/checkout?order='+row.id);await expect(page.locator('[data-checkout]')).toContainText(row.number);}
export async function pickupCodeFromUI(page,row){await buyerView(page,row);const p=page.getByText(/^Код получения \(предъявите только при выдаче\): [0-9A-F]{16}$/);await expect(p).toBeVisible();const code=(await p.textContent()).match(/[0-9A-F]{16}$/)?.[0];if(!code)throw new Error('QA pickup code missing');return code;}
export async function cancellation(page,qa,row){await buyerView(page,row);page.once('dialog',d=>d.accept());const response=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/orders/${row.id}/cancel`&&r.request().method()==='POST');await page.getByRole('button',{name:'Отменить заказ',exact:true}).click();expect((await response).status()).toBe(200);await expect(page.getByText('Заказ отменён',{exact:true}).first()).toBeVisible();await assertOrder(qa,row,'CANCELLED','CANCELLED');for(const i of qa.items)await publicStock(page.context(),i,true);}
