import {tradeTest,expect,fresh,login,uiLogin,staff,http,adminGet,adminPost,buyerPost,cartAdd,cart,readItem,randomUUID,move,transferCommand} from '../helpers/trade.mjs';
import {checkout,quoteInput} from '../helpers/orders.mjs';
import {reserve,sell,completePickup} from '../helpers/sales.mjs';
import {address,addressDb,profileDb,otherBuyer,section} from '../helpers/account.mjs';
import {open} from '../helpers/fittings.mjs';
import {purchase,assertForeign,assertHistoryMaterials,saleDb} from '../helpers/purchase-history.mjs';
import {denial,rejectLeaked} from '../helpers/security.mjs';
import {prepare,race,assertStatuses} from '../helpers/concurrency.mjs';
import {BASE_URL} from '../environment.mjs';
import {scenario,registered,password,status as authStatus} from '../helpers/auth.mjs';
import {mailboxSnapshot,waitForMail,extractAuthLink} from '../helpers/mailpit.mjs';
import {challenges,waitJob} from '../helpers/database.mjs';
import {expireSaleClaim} from '../helpers/purchase-claims.mjs';
const employee=(f,qa,a,fn)=>staff(f.browser,qa,a,fn);
const patch=(c,p,b,status=200,admin=false)=>http(c,p,{method:'PATCH',body:b,status,admin});
const getDenied=async(c,p,status,privateValues=[])=>rejectLeaked(await (await denial(c,p,status)).text(),privateValues);
tradeTest('roles','S01: administrative role matrix and direct endpoint access',async(f,qa)=>{
 for(const a of ['OWNER','MANAGER-A','STAFF-A'])await employee(f,qa,a,async c=>{await adminGet(c,'/me');await adminGet(c,'/employees',a==='OWNER'?200:403);await adminGet(c,'/items');await adminGet(c,'/orders');await adminGet(c,'/reservations');await adminGet(c,'/transfers');await adminGet(c,'/sales');await adminGet(c,'/fittings');await adminGet(c,'/consultations');});
 await login(f.context,qa.buyer);for(const p of ['/me','/employees','/items','/orders','/reservations','/sales','/transfers','/fittings','/consultations'])await getDenied(f.context,'/api/admin'+p,401);
 await fresh(f.browser,async c=>{await getDenied(c,'/api/admin/me',401);await getDenied(c,'/api/account/overview',401);});
});
tradeTest('staffchange','S02: live session permission changes on isolated staff',async(f,qa)=>{
 const a=qa.scenarioStaff('STAFF-TRADE-CHANGE'),p='/employees/'+a.id;
 await fresh(f.browser,async c=>{await login(c,{email:a.email,password:a.password},'ADMIN');expect((await adminGet(c,'/me')).role).toBe('STAFF');await employee(f,qa,'OWNER',async d=>{await patch(d,p,{role:'MANAGER'},200,true);await adminGet(c,'/me',401);await login(c,{email:a.email,password:a.password},'ADMIN');expect((await adminGet(c,'/me')).role).toBe('MANAGER');await http(d,p+'/branches',{admin:true,method:'PUT',body:{branchIds:[qa.branches.B]}});const updated=await adminGet(d,p);expect(updated.role).toBe('MANAGER');expect(updated.branches.map(b=>b.id)).toEqual([qa.branches.B]);await adminGet(c,'/branches/'+qa.branches.B);await adminGet(c,'/branches/'+qa.branches.A,404);await adminPost(d,p+'/disable',{});await adminGet(c,'/me',401);await adminPost(d,p+'/activate',{});await login(c,{email:a.email,password:a.password},'ADMIN');await http(d,p,{admin:true,method:'DELETE',body:{}});await adminGet(c,'/me',401);});});
});
tradeTest('branches','S03: branch item and reserve isolation, unauthorized price mutation',async(f,qa)=>{
 const [a,b]=qa.items;
 await employee(f,qa,'STAFF-A',async c=>{
  await adminGet(c,'/items/'+a.id);
  await adminGet(c,'/items/'+b.id,404);
  await adminGet(c,'/items/'+b.id+'/history',404);
  const beforePrice=await readItem(qa,a);
  await patch(c,'/items/'+a.id+'/price',{version:beforePrice.version,operationId:randomUUID(),priceKopecks:'1',reason:'QA denied'},403,true);
  expect(await readItem(qa,a)).toEqual(beforePrice);
  const r=await reserve(c,qa,a);
  const beforeCancel=await readItem(qa,a);
  expect(beforeCancel.active).toBe(1);
  // Cancellation requires OWNER or MANAGER before looking up the reservation.
  await adminPost(c,'/reservations/'+r.id+'/cancel',{operationId:randomUUID()},403);
  await employee(f,qa,'STAFF-B',async d=>{
   await adminGet(d,'/reservations/'+r.id,404);
   await adminPost(d,'/reservations/'+r.id+'/cancel',{operationId:randomUUID()},403);
  });
  // An authorized role in an unrelated branch must still be denied by scope.
  await employee(f,qa,'MANAGER-B',async d=>{
   await adminGet(d,'/reservations/'+r.id,404);
   await adminPost(d,'/reservations/'+r.id+'/cancel',{operationId:randomUUID()},404);
  });
  await employee(f,qa,'MANAGER-A',async d=>{const row=await adminGet(d,'/reservations/'+r.id);expect(row.status).toBe('ACTIVE');});
  expect(await readItem(qa,a)).toEqual(beforeCancel);
 });
});
tradeTest('orders','S04: buyer and branch isolation of orders and nested order lines',async(f,qa)=>{
 await uiLogin(f.page,qa.buyer);
 const a={...qa,items:qa.items.slice(0,2)},b={...qa,items:qa.items.slice(2)};
 const {row:x}=await checkout(f.page,a,{guest:false});
 expect((await cart(f.context)).cart.length).toBe(0);
 // The first checkout retains its result in tab sessionStorage. Use a new
 // browser context authenticated as the same buyer, as in ordershistory.
 // Do not clear storage or alter the application's recovery behavior.
 const y=await fresh(f.browser,async c=>{
  await login(c,qa.buyer);
  expect((await cart(c)).cart.length).toBe(0);
  const p=await c.newPage();
  const {row}=await checkout(p,b,{guest:false});
  await section(c,'orders/'+row.id);
  return row;
 });
 expect(x.id===y.id).toBe(false);
 expect(x.items.some(l=>l.id===y.items[0].id)).toBe(false);
 await section(f.context,'orders/'+x.id);
 await section(f.context,'orders/'+y.id);
 await otherBuyer(f.browser,qa,async c=>{await getDenied(c,'/api/account/orders/'+x.id,404,[qa.email,x.number]);await getDenied(c,'/api/orders/'+x.id,404,[qa.email,x.number]);});
 await employee(f,qa,'STAFF-D',c=>adminGet(c,'/orders/'+x.id,404));
 await employee(f,qa,'OWNER',async c=>{
  const before=await adminGet(c,'/orders/'+x.id);
  const otherBefore=await adminGet(c,'/orders/'+y.id);
  await adminPost(c,`/orders/${x.id}/items/${y.items[0].id}/confirm`,{operationId:randomUUID(),version:before.version},404);
  expect((await adminGet(c,'/orders/'+x.id)).version).toBe(before.version);
  expect((await adminGet(c,'/orders/'+y.id)).version).toBe(otherBefore.version);
 });
});
tradeTest('moves','S05: source, destination and unrelated transfer permissions',async(f,qa)=>{
 const t=await employee(f,qa,'MANAGER-A',c=>move(c,qa,qa.items[0],'B'));await employee(f,qa,'STAFF-D',c=>adminGet(c,'/transfers/'+t.id,404));await employee(f,qa,'MANAGER-B',c=>transferCommand(c,t.id,'confirm',{},403));await employee(f,qa,'MANAGER-A',c=>transferCommand(c,t.id,'confirm'));await employee(f,qa,'STAFF-B',c=>transferCommand(c,t.id,'dispatch',{},403));await employee(f,qa,'STAFF-A',c=>transferCommand(c,t.id,'dispatch'));await employee(f,qa,'STAFF-A',c=>transferCommand(c,t.id,'receive',{sku:qa.items[0].sku,uin:null,damaged:false},403));await employee(f,qa,'STAFF-B',c=>transferCommand(c,t.id,'receive',{sku:qa.items[0].sku,uin:null,damaged:false}));
});
tradeTest('requests','S06: foreign fitting and consultation data',async(f,qa)=>{
 const {row}=await open(f,qa);const consult=await buyerPost(f.context,'/consultations',{operationId:randomUUID(),firstName:'QA',email:qa.email,phone:qa.phone,preferredContactMethod:'EMAIL',topic:'QA confidential consultation',preferredBranchId:qa.branches.A,consentVersionId:qa.consentId,consent:true},201);await section(f.context,'fittings/'+row.id);await section(f.context,'consultations/'+consult.id);await otherBuyer(f.browser,qa,async c=>{for(const p of ['/api/account/fittings/'+row.id,'/api/fittings/'+row.id,'/api/account/consultations/'+consult.id])await getDenied(c,p,404,[qa.email,qa.phone,row.number,consult.number]);await buyerPost(c,'/fittings/'+row.id+'/cancel',{operationId:randomUUID()},404);});await employee(f,qa,'STAFF-D',async c=>{await adminGet(c,'/fittings/'+row.id,404);await adminGet(c,'/consultations/'+consult.id,404);});
});
tradeTest('profile','S07: profile, addresses, favorites and cart isolation',async(f,qa)=>{
 await login(f.context,qa.buyer);const a=address();await buyerPost(f.context,'/account/addresses',a);const [row]=await section(f.context,'addresses');await cartAdd(f.context,qa.items[0]);await http(f.context,'/shopping/favorites',{method:'PUT',body:{slug:qa.items[0].slug},status:204});const before=await cart(f.context),profile=await profileDb(qa.email);await otherBuyer(f.browser,qa,async c=>{expect((await section(c,'profile')).email===qa.other.email).toBe(true);await patch(c,'/account/profile',{customerId:profile.id,firstName:'QA'},400);await patch(c,'/account/addresses/'+row.id,a,404);await http(c,'/account/addresses/'+row.id,{method:'DELETE',status:404});await http(c,'/shopping/cart/'+before.cart[0].id,{method:'DELETE',status:204});await http(c,'/shopping/favorites/'+before.favorites[0].id,{method:'DELETE',status:204});});expect((await cart(f.context)).cart.map(x=>x.id)).toEqual(before.cart.map(x=>x.id));expect((await cart(f.context)).favorites.map(x=>x.id)).toEqual(before.favorites.map(x=>x.id));expect((await addressDb(qa.email)).length).toBe(1);expect(await profileDb(qa.email)).toEqual(profile);
});
tradeTest('materials','S08: two acquisitions and protected historical assets',async(f,qa)=>{
 await uiLogin(f.page,qa.buyer);const {row}=await checkout(f.page,qa,{guest:false});await completePickup(f,qa,row);const a=await purchase(f,qa,qa.items[0],'ORDER'),b=await purchase(f,qa,qa.items[1],'ORDER');for(const p of [a,b]){await assertForeign(f,qa,p.row);await assertHistoryMaterials(f.context,p.row,p.sale);}const foreign=b.row.photos.find(p=>!a.row.photos.some(x=>x.assetId===p.assetId));expect(Boolean(foreign)).toBe(true);await getDenied(f.context,`/api/account/collection/${a.row.id}/media/${foreign.assetId}/full.webp`,404);await fresh(f.browser,async c=>{for(const d of a.row.documents)await getDenied(c,d.url,401);});
});
tradeTest('claims','S09: expired and foreign offline proof, immutable ownership',async(f,qa)=>{
 const [a,b]=qa.items;let x,y;await employee(f,qa,'STAFF-A',async c=>{const s=await sell(c,qa,a),t=await sell(c,qa,b);x={sale:s,...await adminPost(c,'/sales/'+s.id+'/claim',{})};y={sale:t,...await adminPost(c,'/sales/'+t.id+'/claim',{})};});await expireSaleClaim(qa,b,y.sale);await login(f.context,qa.buyer);await buyerPost(f.context,'/account/collection/claim',{code:y.code},404);await buyerPost(f.context,'/account/collection/claim',{code:x.code});await otherBuyer(f.browser,qa,c=>buyerPost(c,'/account/collection/claim',{code:x.code},404));expect((await section(f.context,'collection')).total).toBe(1);await employee(f,qa,'OWNER',c=>adminPost(c,'/sales/'+x.sale.id+'/claim',{},404));
});
tradeTest('sessions','S10: CSRF, session rotation and concurrent password recovery',async(f,qa)=>{
 const a=await registered(f.page,scenario('security-recovery'));const ctx=await http(f.context,'/auth/context');await login(f.context,a);const current=await http(f.context,'/auth/context');expect(current.csrf===ctx.csrf).toBe(false);await denial(f.context,'/api/account/profile',403,{method:'PATCH',data:{firstName:'QA'},headers:{'x-csrf-token':ctx.csrf}});await denial(f.context,'/api/account/profile',403,{method:'PATCH',data:{firstName:'QA'}});await denial(f.context,'/api/account/profile',403,{method:'PATCH',data:{firstName:'QA'},headers:{origin:'https://example.test','x-csrf-token':current.csrf}});await fresh(f.browser,async c=>{await login(c,a);const before=await mailboxSnapshot(a.email,'RESET_PASSWORD');await authStatus(f.context,'/auth/forgot-password',{email:a.email},202);const [ch]=await challenges(a.email,'RESET_PASSWORD');const mail=await waitForMail(a.email,'RESET_PASSWORD',before);await waitJob(a.email,ch.id,j=>j.status==='SENT');const link=extractAuthLink(mail,'RESET_PASSWORD',ch.id),next=password(),p={id:link.id,secret:link.secret,password:next};await fresh(f.browser,async g=>fresh(f.browser,async h=>{assertStatuses(await race(await prepare(g,'/auth/reset-password',p),await prepare(h,'/auth/reset-password',p)),[[204,400]]);}));await getDenied(c,'/api/account/overview',401);await login(c,{email:a.email,password:next});await authStatus(c,'/auth/reset-password',p,400);});
});
tradeTest('validation','S11: strict API validation and protected fields',async(f,qa)=>{
 const i=qa.items[0];await login(f.context,qa.buyer);await cartAdd(f.context,i);const p=await quoteInput(f.context,qa,{guest:false});for(const extra of [{itemsTotalKopecks:'1'},{customerId:randomUUID()},{status:'COMPLETED'},{lineIds:[]},{consent:false},{phone:'123'}])await buyerPost(f.context,'/orders',{...p,...extra},400);await employee(f,qa,'OWNER',async c=>{const v=(await readItem(qa,i)).version;for(const priceKopecks of ['-1','9223372036854775808',1])await patch(c,'/items/'+i.id+'/price',{version:v,operationId:randomUUID(),priceKopecks,reason:'QA'},400,true);});expect((await readItem(qa,i)).orders).toBe(0);expect((await readItem(qa,i)).price).toBe(i.priceKopecks);
});
tradeTest('media','S12: corrupted media denied and protected gallery unchanged',async(f,qa)=>{
 const i=qa.items[0];
 await employee(f,qa,'OWNER',async c=>{
  const p='/products/'+i.productId+'/media',before=await adminGet(c,p);
  const {csrf}=await http(c,'/auth/context',{admin:true});
  // The declared MIME type is untrusted: invalid signature is 415, while
  // a recognized PNG signature with an invalid image body is 422.
  for(const [bytes,status] of [
   [Buffer.from('QA not an image'),415],
   [Buffer.from([137,80,78,71,13,10,26,10,1,2,3]),422]
  ]){
   const r=await c.request.post(BASE_URL+'/api/admin'+p+'/uploads',{
    headers:{origin:BASE_URL,'x-csrf-token':csrf,'x-upload-id':randomUUID()},
    multipart:{photo:{name:'qa-invalid.png',mimeType:'image/png',buffer:bytes}},
    maxRedirects:0,timeout:30000
   });
   if(r.status()!==status)throw new Error(`QA_HTTP SECURITY expected=${status} actual=${r.status()}`);
   expect(await adminGet(c,p)).toEqual(before);
  }
  await getDenied(c,'/api/admin'+p+'/preview/'+randomUUID()+'/thumb.webp',404);
 });
 await employee(f,qa,'STAFF-D',c=>adminGet(c,'/items/'+i.id+'/media',404));
});
