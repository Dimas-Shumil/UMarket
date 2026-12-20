import {expect,http,fresh,login,uiLogin} from './trade.mjs';
import {withDatabase} from './database.mjs';
export const accountRoot=page=>page.locator('.account-live-section');
export async function accountPage(page,section){await page.goto('/account'+(section?'/'+section:''));await expect(accountRoot(page)).toBeVisible();return accountRoot(page);}
export const section=(c,name,query='')=>http(c,'/account/'+name+query);
export async function detail(page,sectionName,row){const host=await accountPage(page,sectionName+'/'+row.id);await expect(host).toContainText(row.number??row.snapshot.name);return host;}
export async function emptyCollection(c){expect((await section(c,'collection')).total).toBe(0);}
export async function otherBuyer(browser,qa,fn){return fresh(browser,async c=>{if(!qa.other)throw new Error('QA missing independent buyer');await login(c,qa.other);return fn(c);});}
export async function profileDb(email){return withDatabase(async db=>{const {rows:[r]}=await db.query(`SELECT p.id,p."firstName",p."lastName",p.phone,u."emailVerifiedAt",(SELECT count(*)::int FROM "ConsentEvent" c WHERE c."customerId"=p.id AND c.action='ACCEPT' AND c.purpose='personal-data-consent') AS consents FROM "CustomerProfile" p JOIN "User" u ON u.id=p."userId" WHERE u."emailKey"=$1`,[email]);if(!r)throw new Error('QA missing profile');return r;});}
export async function addressDb(email){return withDatabase(async db=>(await db.query(`SELECT a.id,a.label,a.recipient,a.region,a.city,a.street,a.house,a.postal,a.apartment,a."isDefault" FROM "Address" a JOIN "CustomerProfile" p ON p.id=a."customerId" JOIN "User" u ON u.id=p."userId" WHERE u."emailKey"=$1 ORDER BY a."isDefault" DESC,a.id`,[email])).rows);}
export const address=(label='QA адрес',house='1')=>({label,recipient:'QA Test',region:'QA Регион',city:'QA Город',postal:'000000',street:'QA Улица',house,apartment:'2'});
export async function fillFields(form,fields){for(const [k,v] of Object.entries(fields))await form.locator(`[name=${k}]`).fill(v??'');}
export async function addAddress(page,fields){const host=await accountPage(page,'addresses');const form=host.locator('form').filter({has:page.getByRole('button',{name:'Добавить',exact:true})});await fillFields(form,fields);const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/account/addresses'&&r.request().method()==='POST');await form.getByRole('button',{name:'Добавить',exact:true}).click();expect((await response).status()).toBe(200);await expect(host.getByRole('heading',{name:fields.label,exact:true})).toBeVisible();}
export async function relogin(page,buyer){
 await accountPage(page,'');
 const [logout]=await Promise.all([
  page.waitForResponse(r=>new URL(r.url()).pathname==='/api/auth/logout'&&r.request().method()==='POST'),
  page.getByRole('button',{name:'Выйти',exact:true}).click()
 ]);
 expect(logout.status()).toBe(204);
 // The real account redirects guests to the dedicated login page.
 await expect.poll(()=>new URL(page.url()).pathname).toBe('/login');
 await expect(page.locator('#auth-email')).toBeVisible();
 expect((await page.context().request.get('/api/account/overview')).status()).toBe(401);
 await uiLogin(page,buyer);
 expect((await page.context().request.get('/api/account/overview')).status()).toBe(200);
}
