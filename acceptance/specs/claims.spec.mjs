import {tradeTest,expect,uiLogin,login,fresh,staff,http,buyerPost,adminPost,randomUUID} from '../helpers/trade.mjs';
import {checkout} from '../helpers/orders.mjs';
import {completePickup,reserve,sell} from '../helpers/sales.mjs';
import {accountPage,section,detail,emptyCollection,otherBuyer} from '../helpers/account.mjs';
import {purchase,saleDb,assertForeign,assertHistoryMaterials} from '../helpers/purchase-history.mjs';
import {guestLink,requestClaim,expireOrderClaim,expireSaleClaim,assertSaleLink} from '../helpers/purchase-claims.mjs';
import {mailboxSnapshot,expectNoNewMail} from '../helpers/mailpit.mjs';
const claim=(c,number,secret,status=200)=>buyerPost(c,'/orders/claim/confirm',{number,secret},status);
async function guest(f,qa){const {row}=await checkout(f.page,{...qa,guestEmail:qa.email});const before=await guestLink(qa,row);expect(before.original).toBeNull();expect(before.customerId).toBeNull();await completePickup(f,qa,row);return {row,before};}
async function linked(f,qa,row,before,method){const after=await guestLink(qa,row);expect(after.customerId===after.expected).toBe(true);expect(after.proofMethod).toBe(method);for(const k of ['original','guestSessionId','originalClaimEmail','email'])expect(after[k]===before[k]).toBe(true);await detail(f.page,'orders',row);const {row:p}=await purchase(f,qa,qa.items[0],'ORDER');expect(p.source.id===row.id).toBe(true);expect((await section(f.page.context(),'collection')).total).toBe(1);await assertForeign(f,qa,p);}
tradeTest('cookie','P01: cookie proof and confirmed account, no duplicate ownership',async(f,qa)=>{
 const {row,before}=await guest(f,qa);await fresh(f.browser,async c=>{await login(c,qa.buyer);await buyerPost(c,'/orders/'+row.id+'/claim',{},404);await emptyCollection(c);});
 await uiLogin(f.page,qa.buyer);await buyerPost(f.context,'/orders/'+row.id+'/claim',{});await buyerPost(f.context,'/orders/'+row.id+'/claim',{});await linked(f,qa,row,before,'COOKIE_EMAIL');await otherBuyer(f.browser,qa,c=>buyerPost(c,'/orders/'+row.id+'/claim',{},404));
});
tradeTest('email','P02: guest claim through actual Mailpit letter',async(f,qa)=>{
 const {row,before}=await guest(f,qa);await fresh(f.browser,async c=>{const p=await c.newPage();await uiLogin(p,qa.buyer);await emptyCollection(c);const host=await accountPage(p,'orders');const request=host.locator('form').filter({has:p.getByRole('button',{name:'Запросить подтверждение',exact:true})});const {secret}=await requestClaim(c,qa,row,async()=>{await request.locator('[name=number]').fill(row.number);await request.getByRole('button',{name:'Запросить подтверждение',exact:true}).click();await expect(request.getByRole('status')).toContainText('Если заказ доступен');});
 const confirm=host.locator('form').filter({has:p.getByRole('button',{name:'Подтвердить привязку',exact:true})});await confirm.locator('[name=number]').fill(row.number);await confirm.locator('[name=secret]').fill(secret);await confirm.getByRole('button',{name:'Подтвердить привязку',exact:true}).click();await p.waitForURL('**/account/orders/'+row.id);await claim(c,row.number,secret);await linked({...f,page:p},qa,row,before,'EMAIL_TOKEN');await otherBuyer(f.browser,qa,c2=>claim(c2,row.number,secret,404));});
 await http(f.context,'/orders/'+row.id,{status:404});
});
tradeTest('emailexpiry','P03: wrong and expired token cannot bind order',async(f,qa)=>{
 const {row}=await guest(f,qa);await fresh(f.browser,async c=>{await login(c,qa.buyer);const {id,secret}=await requestClaim(c,qa,row);await claim(c,row.number,(secret[0]==='A'?'B':'A')+secret.slice(1),404);await expireOrderClaim(qa,row,id);await claim(c,row.number,secret,404);await http(c,'/account/orders/'+row.id,{status:404});await emptyCollection(c);expect((await guestLink(qa,row)).customerId).toBeNull();const before=await mailboxSnapshot(qa.email,'ORDER_ACCOUNT_CLAIM');await buyerPost(c,'/orders/claim/request',{number:'QA-NOT-FOUND'},202);await expectNoNewMail(qa.email,'ORDER_ACCOUNT_CLAIM',before);});
});
async function offline(f,qa,{expiry=false,employee=false}={}){
 await uiLogin(f.page,qa.buyer);const i=qa.items[0];let sale,code;await staff(f.browser,qa,'STAFF-'+i.branch,async c=>{const hold=employee?await reserve(c,qa,i):undefined;sale=await sell(c,qa,i,hold);code=(await adminPost(c,'/sales/'+sale.id+'/claim',{})).code;});const history=await saleDb(qa,i);await emptyCollection(f.context);await staff(f.browser,qa,'STAFF-A',c=>adminPost(c,'/sales/'+sale.id+'/claim',{},404));
 await buyerPost(f.context,'/account/collection/claim',{code:'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ'===code?'YYYYY-YYYYY-YYYYY-YYYYY':'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ'},404);
 if(expiry){await expireSaleClaim(qa,i,sale);await buyerPost(f.context,'/account/collection/claim',{code},404);const old=code;await staff(f.browser,qa,'STAFF-'+i.branch,async c=>{code=(await adminPost(c,'/sales/'+sale.id+'/claim',{})).code;});await buyerPost(f.context,'/account/collection/claim',{code:old},404);}
 const host=await accountPage(f.page,'collection');const form=host.locator('form');await form.locator('[name=code]').fill(code.toLowerCase().replaceAll('-',' '));await form.getByRole('button',{name:'Добавить покупку',exact:true}).click();await f.page.waitForURL('**/account/collection/'+sale.id);await assertSaleLink(qa,sale);const {row}=await purchase(f,qa,i,'OFFLINE');expect((await section(f.context,'collection')).total).toBe(1);await assertForeign(f,qa,row);if(i.documents.length)await assertHistoryMaterials(f.context,row,history);await buyerPost(f.context,'/account/collection/claim',{code},404);await otherBuyer(f.browser,qa,c=>buyerPost(c,'/account/collection/claim',{code},404));expect(await saleDb(qa,i)).toEqual(history);await assertSaleLink(qa,sale);
}
tradeTest('offline','P04: ordinary offline purchase, issued code and owner isolation',async(f,qa)=>offline(f,qa));
tradeTest('offlineexpiry','P05: expired code, staff reissue and invalid previous proof',async(f,qa)=>offline(f,qa,{expiry:true}));
tradeTest('employeeclaim','P06: real purchase from employee reserve',async(f,qa)=>offline(f,qa,{employee:true}));
