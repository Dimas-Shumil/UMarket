import {tradeTest,expect,staff,uiLogin,randomUUID,buyerPost,http,adminGet,fittingCommand,fittingDb,expireFitting,publicStock,readItem,transferCommand,later} from '../helpers/trade.mjs';
import {tradeMail} from '../helpers/trade-mail.mjs';
import {visitInHours} from '../../services/fitting-policy.js';
import {withDatabase} from '../helpers/database.mjs';
import {poll} from '../helpers/polling.mjs';
function branchTime(b){return {...b,hours:b.hours.map(h=>({...h,opensAt:new Date(h.opensAt),closesAt:new Date(h.closesAt)}))};}
function slot(b,end=Date.now()+86400000){b=branchTime(b);for(let t=Math.ceil((Date.now()+300000)/60000)*60000;t<end;t+=300000){if(visitInHours(b,new Date(t)))return new Date(t);}throw new Error('QA fitting: no valid visit slot before expiry');}
function local(d,b){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('sv-SE',{timeZone:b.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(p=>[p.type,p.value]));
 return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
async function fittingStep(stage,fn){
 try{return await fn();}catch(cause){throw new Error(`QA_FITTING ${stage}`,{cause});}
}
const fittingPath=/^\/fitting\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
async function open({page},qa,dest=qa.items[0].branch){
 const [i]=qa.items;
 await fittingStep('LOGIN',()=>uiLogin(page,qa.buyer,'BUYER'));
 const b=await fittingStep('CONTEXT',async()=>{
  const ctx=await http(page.context(),'/fittings/context?itemId='+i.id);
  const branch=ctx.branches.find(b=>b.id===qa.branches[dest]);
  expect(Boolean(branch)).toBe(true);
  return branch;
 });
 await fittingStep('OPEN_FORM',async()=>{
  await page.goto(`/product/${i.slug}?item=${i.sku}`);
  await page.getByRole('link',{name:'Записаться на примерку',exact:true}).click();
 });
 const form=page.locator('[data-fitting-form] form');
 await fittingStep('FORM_FIELDS',async()=>{
  await expect(form).toBeVisible();
  await form.locator('select').selectOption(b.id);
  const visit=local(slot(b),b);
  await form.locator('[name=visit]').fill(visit);
  await expect(form.locator('[name=visit]')).toHaveValue(visit);
  await form.locator('[name=firstName]').fill('QA');
  await form.locator('[name=phone]').fill(qa.phone);
  await form.locator('[name=consent]').check();
 });
 // The application navigates immediately on a successful POST. Reading the
 // response body after navigation can fail in Chromium; retain only the HTTP
 // status and operation identifier, then recover the result via the real API.
 const [res]=await fittingStep('SUBMIT',()=>Promise.all([
  page.waitForResponse(r=>new URL(r.url()).pathname==='/api/fittings'&&r.request().method()==='POST',{timeout:15000}),
  form.getByRole('button',{name:'Отправить заявку',exact:true}).click({timeout:15000}),
 ]));
 if(res.status()!==201)throw new Error(`QA_HTTP FITTING_SUBMIT expected=201 actual=${res.status()}`);
 const row=await fittingStep('RESULT',async()=>{
  const operationId=res.request().postDataJSON()?.operationId;
  expect(typeof operationId==='string'&&/^[a-f0-9-]{36}$/i.test(operationId)).toBe(true);
  await page.waitForURL(url=>fittingPath.test(url.pathname),{timeout:15000});
  const result=await http(page.context(),'/fittings/operations/'+operationId);
  expect(new URL(page.url()).pathname==='/fitting/'+result.id).toBe(true);
  expect(result.item.id===i.id).toBe(true);
  await expect(page.locator('[data-fitting-form]')).toContainText(result.number);
  return {...result,mailEmail:qa.email};
 });
 await fittingStep('DATABASE',async()=>{
  const db=await fittingDb(qa,row.id);
  expect(db.status).toBe('PENDING_CONFIRMATION');
  expect(db.hold).toBe('ACTIVE');
 });
 await fittingStep('STOCK',()=>publicStock(page.context(),i,false));
 await fittingStep('CREATE_MAIL_STAFF',()=>tradeMail(qa,row,'FITTING_EVENT',{event:'CREATE',staff:true}));
 await fittingStep('CREATE_MAIL_BUYER',()=>tradeMail(qa,row,'FITTING_EVENT',{event:'CREATE'}));
 return {row,b};
}
async function confirm(c,qa,row){const live=await fittingCommand(c,row.id,'confirm');expect(live.status).toBe('CONFIRMED');await tradeMail(qa,{...live,mailEmail:qa.email},'FITTING_EVENT',{event:'CONFIRM'});return live;}
async function schedule(c,qa,row,b){const settings=await adminGet(c,'/settings/reservations'),scheduledVisitAt=slot(b,+new Date(row.expiresAt)-settings.fittingLateMinutes*60000).toISOString();const next=await fittingCommand(c,row.id,'schedule',{scheduledVisitAt});await tradeMail(qa,{...next,mailEmail:qa.email},'FITTING_EVENT',{event:'SCHEDULE'});return {next,settings};}
tradeTest('guest','T18: guest cannot request fitting without verified account',async({page},qa)=>{const [i]=qa.items;await page.goto(`/product/${i.slug}?item=${i.sku}`);await page.getByRole('link',{name:'Записаться на примерку'}).click();await expect(page.locator('[data-fitting-status]')).toContainText('войдите в аккаунт');const ctx=await http(page.context(),'/fittings/context?itemId='+i.id),b=ctx.branches.find(b=>b.id===i.branchId);await buyerPost(page.context(),'/fittings',{operationId:randomUUID(),itemId:i.id,destinationBranchId:b.id,requestedVisitAt:slot(b).toISOString(),firstName:'QA',phone:qa.phone,consent:true,consentVersionId:qa.consentId},401);await publicStock(page.context(),i,true);});
tradeTest('cancel','T19: buyer cancels confirmed fitting, hold is released',async(f,qa)=>{
 const {row}=await open(f,qa);
 await staff(f.browser,qa,'OWNER',async c=>{
  const p=await c.newPage();
  await p.goto('/admin/fittings?id='+row.id);
  await expect(p.locator('#requests-content').getByRole('heading',{name:row.number,exact:true})).toBeVisible();
  await confirm(c,qa,row);
 });
 await fittingStep('CANCEL_READY',async()=>{
  await f.page.reload();
  await expect(f.page.locator('[data-fitting-form]').getByRole('button',{name:'Отменить заявку',exact:true})).toBeVisible();
 });
 f.page.once('dialog',d=>d.accept());
 const [res]=await fittingStep('CANCEL_SUBMIT',()=>Promise.all([
  f.page.waitForResponse(r=>new URL(r.url()).pathname===`/api/fittings/${row.id}/cancel`&&r.request().method()==='POST',{timeout:15000}),
  f.page.locator('[data-fitting-form]').getByRole('button',{name:'Отменить заявку',exact:true}).click({timeout:15000}),
 ]));
 if(res.status()!==200)throw new Error(`QA_HTTP FITTING_CANCEL expected=200 actual=${res.status()}`);
 await fittingStep('CANCEL_RENDERED',()=>expect(f.page.locator('[data-fitting-form]')).toContainText('Заявка отменена'));
 await fittingStep('CANCEL_DATABASE',async()=>{
  const db=await fittingDb(qa,row.id);
  expect(db.status).toBe('CANCELLED');
  expect(db.hold).toBe('CANCELLED');
 });
 await fittingStep('CANCEL_STOCK',()=>publicStock(f.page.context(),qa.items[0],true));
});
tradeTest('remote','T20: fitting in another branch, actual movement and preserved hold',async(f,qa)=>{const {row,b}=await open(f,qa,'C');await staff(f.browser,qa,'OWNER',async c=>{const confirmed=await confirm(c,qa,row);const moving=await fittingCommand(c,row.id,'transfer',{expectedArrivalAt:later()});const t=moving.transfers[0];await transferCommand(c,t.id,'confirm');await transferCommand(c,t.id,'dispatch');const dispatched=await adminGet(c,'/fittings/'+row.id);await tradeMail(qa,{...dispatched,mailEmail:qa.email},'FITTING_EVENT',{event:'TRANSFER_DISPATCH'});await publicStock(f.page.context(),qa.items[0],false);await transferCommand(c,t.id,'receive',{sku:qa.items[0].sku,uin:null,damaged:false});const received=await adminGet(c,'/fittings/'+row.id);await tradeMail(qa,{...received,mailEmail:qa.email},'FITTING_EVENT',{event:'TRANSFER_RECEIVED'});expect(received.ready).toBe(true);expect(received.reservation.id===confirmed.reservation.id).toBe(true);expect((await fittingDb(qa,row.id)).branchId===qa.branches.C).toBe(true);await schedule(c,qa,received,b);await fittingCommand(c,row.id,'cancel',{reason:'QA завершение'});});expect((await fittingDb(qa,row.id)).hold).toBe('CANCELLED');await publicStock(f.page.context(),qa.items[0],true);});
tradeTest('expire','T21: real background worker expires scenario hold',async(f,qa)=>{const {row}=await open(f,qa);const db=await expireFitting(qa,row);expect(db.status).toBe('CANCELLED');expect(db.hold).toBe('EXPIRED');await publicStock(f.page.context(),qa.items[0],true);});
async function visit(f,qa,sale){const {row,b}=await open(f,qa);if(!visitInHours(branchTime(b),new Date()))throw new Error('QA fitting check-in requires branch working hours');await staff(f.browser,qa,'OWNER',async c=>{const confirmed=await confirm(c,qa,row);await schedule(c,qa,confirmed,b);const arrived=await fittingCommand(c,row.id,'check-in');expect(arrived.status).toBe('IN_PROGRESS');if(sale){await f.page.reload();const code=f.page.getByText(/^Код для сотрудника: [0-9A-F]{16}$/);await expect(code).toBeVisible();const confirmationCode=(await code.textContent()).match(/[0-9A-F]{16}$/)[0],i=qa.items[0],operationId=randomUUID(),settings=await adminGet(c,'/settings/sales');await fittingCommand(c,row.id,'sale',{sale:{itemId:i.id,operationId,reservationId:arrived.reservation.id,confirmationCode,version:(await readItem(qa,i)).version,settingsVersion:settings.version,expectedBaseKopecks:i.priceKopecks,expectedCatalogKopecks:i.priceKopecks,expectedTotalKopecks:i.priceKopecks,discountMode:'percent',discountValue:'0',discountReason:'',paymentMethod:'CASH'}},200,operationId);}else await fittingCommand(c,row.id,'complete',{reason:'QA примерка без покупки'});});const db=await fittingDb(qa,row.id);expect(db.status).toBe('COMPLETED');expect(db.outcome).toBe(sale?'PURCHASED':'NO_PURCHASE');expect(db.hold).toBe(sale?'COMPLETED':'CANCELLED');await publicStock(f.page.context(),qa.items[0],!sale);}
tradeTest('visit','T22: fitting check-in and completion without purchase',async(f,qa)=>visit(f,qa,false));
tradeTest('sale','T23: fitting purchase with code obtained from browser',async(f,qa)=>visit(f,qa,true));
tradeTest('noShow','T24: no-show processed by real background worker',async(f,qa)=>{const {row,b}=await open(f,qa);await staff(f.browser,qa,'OWNER',async c=>{const confirmed=await confirm(c,qa,row),{next,settings}=await schedule(c,qa,confirmed,b);await fittingCommand(c,row.id,'no-show',{reason:'QA преждевременно'},409);const db=await fittingDb(qa,row.id);await withDatabase(async client=>{const r=await client.query(`UPDATE "FittingRequest" f SET "scheduledVisitAt"=now()-make_interval(mins=>$5::int)-interval '1 second',version=f.version+1,"updatedAt"=now() FROM "Reservation" r WHERE f.id=$1 AND f.email=$2 AND f."itemId"=$3 AND f.version=$4 AND f.status='SCHEDULED' AND f."reservationId"=r.id AND r.status='ACTIVE' AND r."expiresAt">now()`,[row.id,qa.email,db.itemId,next.version,settings.fittingLateMinutes]);if(r.rowCount!==1)throw new Error('QA invalid no-show scope');});});const result=await poll(async()=>{const r=await fittingDb(qa,row.id);return r.outcome==='NO_SHOW'?r:null;},{timeout:90000,label:'fitting no-show'});expect(result.status).toBe('COMPLETED');expect(result.hold).toBe('CANCELLED');await publicStock(f.page.context(),qa.items[0],true);});
