import {test,expect,scenario,register,verify,fresh,uiLogin,login,status} from '../helpers/auth.mjs';
import {waitForMail,extractVerificationCode,mailboxSnapshot,matching} from '../helpers/mailpit.mjs';
import {user,challenges,consent,waitJob,alterChallenge} from '../helpers/database.mjs';
import {fixtureContext} from '../helpers/fixture-context.mjs';

test('REG: browser validation, real registration and email confirmation',async({page,context,browser})=>{
 const a=scenario('register'),qa=await fixtureContext();
 await page.goto('/');
 await page.locator('a[data-account-nav]:visible').first().click();
 await expect(page.locator('#auth-email')).toBeVisible();
 await expect(page.locator('body > .auth-backdrop')).toHaveCSS('position','fixed');
 const submitFill=page.locator('.auth-form button[type=submit] .product-action__fill');
 await expect(submitFill).toHaveCSS('clip-path','inset(0px)');
 const header=page.locator('.store-header');
 await expect(header).toBeVisible();
 await expect(page.locator('.store-footer a[href="/privacy-policy"]')).toBeVisible();
 await header.locator('[data-dialog="search"]:visible').click();
 const search=page.locator('#dialog-search');
 await expect(search.locator('input[type="search"]')).toBeVisible();
 await search.getByRole('button',{name:'Закрыть'}).click();
 const switcher=page.locator('[data-auth-switch]');
 const loginTab=switcher.getByRole('link',{name:'Вход'});
 const registerTab=switcher.getByRole('link',{name:'Регистрация'});
 await expect(loginTab).toHaveAttribute('aria-current','page');
 await expect(registerTab.locator('.product-action__fill')).toHaveCSS('clip-path','inset(0px 100% 0px 0px)');
 const original=await switcher.elementHandle();
 await registerTab.click();
 await expect(page.locator('#auth-consent')).toBeVisible();
 const summary=page.locator('.auth-consent summary');
 await expect(summary).toHaveCSS('list-style-type','none');
 await summary.press('Enter');
 await expect(page.locator('.auth-consent')).toHaveAttribute('open','');
 await summary.press('Enter');
 await expect(page.locator('.auth-consent')).not.toHaveAttribute('open','');
 await expect(registerTab).toHaveAttribute('aria-current','page');
 expect(await original.evaluate(node=>node===document.querySelector('[data-auth-switch]'))).toBe(true);
 const submit=page.locator('[data-auth] .auth-form button[type=submit]');await submit.click();await expect(page.locator('#auth-email')).toHaveAttribute('aria-invalid','true');
 await page.locator('#auth-email').fill('bad');await submit.click();await expect(page.locator('#auth-email')).toHaveAttribute('aria-invalid','true');await page.locator('#auth-email').fill(a.email);await page.locator('#auth-password').fill('short');await page.locator('#auth-confirm').fill('different');await submit.click();await expect(page.locator('#auth-password')).toHaveAttribute('aria-invalid','true');await page.locator('#auth-password').fill(a.password);await page.locator('#auth-confirm').fill(a.password);await submit.click();await expect(page.locator('#auth-consent')).toHaveAttribute('aria-invalid','true');expect(Boolean(await user(a.email))).toBe(false);
 const {before,challenge}=await register(page,a);expect((await user(a.email)).status).toBe('PENDING');expect(await consent(a.email,qa.consentId)).toBe(1);const mail=await waitForMail(a.email,'VERIFY_EMAIL',before);const code=extractVerificationCode(mail);const job=await waitJob(a.email,challenge.id,j=>j.status==='SENT');expect(job.dedupKey==='auth:'+challenge.id&&Boolean(job.sentAt)&&Object.keys(job.payload).length===0).toBe(true);
 await fresh(browser,async c=>{await login(c,a,'BUYER',401);await status(c,'/auth/verify-contact',{email:a.email,code},400);});
 const wrong=String((Number(code)+1)%1000000).padStart(6,'0');await status(context,'/auth/verify-contact',{email:a.email,code:wrong},400);expect((await challenges(a.email,'VERIFY_EMAIL'))[0].attempts).toBe(1);await verify(page,a,code);const u=await user(a.email);expect(u.status==='ACTIVE'&&Boolean(u.emailVerifiedAt)).toBe(true);await status(context,'/auth/verify-contact',{email:a.email,code},400);
 await uiLogin(page,a);expect((await context.request.get('/api/account/overview')).status()).toBe(200);await status(context,'/auth/logout',{},204);expect((await context.request.get('/api/account/overview')).status()).toBe(401);await uiLogin(page,a);
 const count=(await challenges(a.email,'VERIFY_EMAIL')).length;await fresh(browser,async c=>{await status(c,'/auth/register',{...a,versionId:qa.consentId,consent:true},202);});expect((await challenges(a.email,'VERIFY_EMAIL')).length).toBe(count);expect((await matching(a.email,'VERIFY_EMAIL')).length).toBe(1);
});
test('REG: resend cooldown, expiry, attempt and issuance limits',async({page,context})=>{
 const a=scenario('resend');const first=await register(page,a);const old=extractVerificationCode(await waitForMail(a.email,'VERIFY_EMAIL',first.before));await waitJob(a.email,first.challenge.id,j=>j.status==='SENT');await status(context,'/auth/resend',{email:a.email},202);expect((await challenges(a.email,'VERIFY_EMAIL')).length).toBe(1);
 await alterChallenge(a.email,first.challenge.id,'expire');await status(context,'/auth/verify-contact',{email:a.email,code:old},400);let current=first.challenge;
 // Expired first challenge is outside the hourly window; five newly issued challenges count toward it.
 for(let i=0;i<5;i++){if(i>0)await alterChallenge(a.email,current.id,'resend');const before=await mailboxSnapshot(a.email,'VERIFY_EMAIL');await status(context,'/auth/resend',{email:a.email},202);const rows=await challenges(a.email,'VERIFY_EMAIL');current=rows[0];expect(rows.length).toBe(i+2);const code=extractVerificationCode(await waitForMail(a.email,'VERIFY_EMAIL',before));await waitJob(a.email,current.id,j=>j.status==='SENT');if(i===0){expect(Boolean(rows.find(c=>c.id===first.challenge.id)?.consumedAt)).toBe(true);const wrong=String((Number(code)+1)%1000000).padStart(6,'0');for(let n=0;n<5;n++)await status(context,'/auth/verify-contact',{email:a.email,code:wrong},400);expect((await challenges(a.email,'VERIFY_EMAIL'))[0].attempts).toBe(5);await status(context,'/auth/verify-contact',{email:a.email,code},400);}}
 await alterChallenge(a.email,current.id,'resend');await status(context,'/auth/resend',{email:a.email},202);expect((await challenges(a.email,'VERIFY_EMAIL')).length).toBe(6);expect((await matching(a.email,'VERIFY_EMAIL')).length).toBe(6);
});
