import {tradeTest,expect,uiLogin,staff,consultCommand,consultationDb,adminGet,randomUUID,buyerPost} from '../helpers/trade.mjs';
import {tradeMail} from '../helpers/trade-mail.mjs';
async function consultation({page,browser},qa,customer){
 if(customer)await uiLogin(page,qa.buyer,'BUYER');
 await page.goto('/');
 await page.locator('#consultation [data-dialog=consultation]').click();
 const form=page.locator('#dialog-consultation form[data-demo-form="consultation"]');
 await expect(form).toHaveCount(1);
 await expect(form).toBeVisible();
 await form.locator('[name=name]').fill('QA');
 await form.locator('[name=phone]').fill(qa.phone);
 await form.locator('[name=email]').fill(customer?qa.email:qa.guestEmail);
 await form.locator('[name=topic]').fill('QA консультация');
 await form.getByLabel('Предпочтительный способ связи').selectOption('EMAIL');
 await form.getByLabel('Предпочтительный филиал (необязательно)').selectOption(qa.branches.A);
 await form.locator('[name=consent]').check();
 const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/consultations'&&r.request().method()==='POST');
 await form.getByRole('button',{name:'Отправить заявку'}).click();
 const res=await response;
 expect([200,201]).toContain(res.status());
 const row=await res.json();
 row.mailEmail=customer?qa.email:qa.guestEmail;
 await expect(form.getByRole('status')).toBeVisible();
 await expect(form.getByRole('status')).toContainText(row.number);
 // Public consultation creation deliberately returns no version; read it from the
 // guarded, scenario-scoped database before looking up the exact CREATE job.
 const db=await consultationDb(qa,row.id);
 expect(db.status).toBe('NEW');
 expect(db.version).toBe(1);
 expect(Boolean(db.customerId)).toBe(customer);
 expect(db.assignedBranchId===qa.branches.A).toBe(true);
 await tradeMail(qa,row,'CONSULTATION_EVENT',{event:'CREATE',staff:true,version:db.version});
 await buyerPost(page.context(),'/consultations',{...res.request().postDataJSON(),operationId:randomUUID(),consent:false},400);
 await staff(browser,qa,'STAFF-D',c=>adminGet(c,'/consultations/'+row.id,404));
 await staff(browser,qa,'OWNER',async c=>{
 const p=await c.newPage();
 await p.goto('/admin/consultations?id='+row.id);
 await expect(p.locator('#requests-content').getByRole('heading',{name:row.number,exact:true})).toBeVisible();
 const options=await adminGet(c,`/consultations/${row.id}/assignees?branchId=${qa.branches.A}`);
 const employees=Array.isArray(options)?options:options.employees;
 const employee=employees.find(e=>e.role==='STAFF');
 expect(Boolean(employee)).toBe(true);
 const assigned=await consultCommand(c,row.id,'assign',{branchId:qa.branches.A,employeeId:employee.id});
 await tradeMail(qa,{...assigned,mailEmail:row.mailEmail},'CONSULTATION_EVENT',{event:'ASSIGN',staff:true});
 expect((await consultationDb(qa,row.id)).responsibleEmployeeId===employee.id).toBe(true);
 });
 await staff(browser,qa,'STAFF-A',async c=>{
 await consultCommand(c,row.id,'start');
 await consultCommand(c,row.id,'wait-customer');
 await consultCommand(c,row.id,'resume');
 await consultCommand(c,row.id,'comment',{reason:'QA комментарий'});
 await consultCommand(c,row.id,'complete',{reason:'QA консультация завершена'});
 await consultCommand(c,row.id,'start',{},409);
 const history=await adminGet(c,`/consultations/${row.id}/history`);
 expect(history.length).toBeGreaterThanOrEqual(7);
 });
 const end=await consultationDb(qa,row.id);
 expect(end.status).toBe('COMPLETED');
 expect(end.operations).toBeGreaterThanOrEqual(7);
}
tradeTest('guest','T25: guest consultation and actual staff workflow',async(f,qa)=>consultation(f,qa,false));
tradeTest('customer','T26: signed-in consultation, consent validation and history',async(f,qa)=>consultation(f,qa,true));
