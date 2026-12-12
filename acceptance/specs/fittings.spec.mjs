import {tradeTest,expect,staff,uiLogin,randomUUID,buyerPost,http,adminGet,fittingCommand,fittingDb,expireFitting,publicStock,readItem,transferCommand,later} from '../helpers/trade.mjs';
import {tradeMail} from '../helpers/trade-mail.mjs';
import {visitInHours} from '../../services/fitting-policy.js';
import {withDatabase} from '../helpers/database.mjs';
import {poll} from '../helpers/polling.mjs';
import {open,confirm,schedule,slot,fittingStep,visit} from '../helpers/fittings.mjs';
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
tradeTest('visit','T22: fitting check-in and completion without purchase',async(f,qa)=>visit(f,qa,false));
tradeTest('sale','T23: fitting purchase with code obtained from browser',async(f,qa)=>visit(f,qa,true));
tradeTest('noShow','T24: no-show processed by real background worker',async(f,qa)=>{const {row,b}=await open(f,qa);await staff(f.browser,qa,'OWNER',async c=>{const confirmed=await confirm(c,qa,row),{next,settings}=await schedule(c,qa,confirmed,b);await fittingCommand(c,row.id,'no-show',{reason:'QA преждевременно'},409);const db=await fittingDb(qa,row.id);await withDatabase(async client=>{const r=await client.query(`UPDATE "FittingRequest" f SET "scheduledVisitAt"=now()-make_interval(mins=>$5::int)-interval '1 second',version=f.version+1,"updatedAt"=now() FROM "Reservation" r WHERE f.id=$1 AND f.email=$2 AND f."itemId"=$3 AND f.version=$4 AND f.status='SCHEDULED' AND f."reservationId"=r.id AND r.status='ACTIVE' AND r."expiresAt">now()`,[row.id,qa.email,db.itemId,next.version,settings.fittingLateMinutes]);if(r.rowCount!==1)throw new Error('QA invalid no-show scope');});});const result=await poll(async()=>{const r=await fittingDb(qa,row.id);return r.outcome==='NO_SHOW'?r:null;},{timeout:90000,label:'fitting no-show'});expect(result.status).toBe('COMPLETED');expect(result.hold).toBe('CANCELLED');await publicStock(f.page.context(),qa.items[0],true);});
