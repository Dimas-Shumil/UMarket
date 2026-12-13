import { test as base,expect } from '@playwright/test';
import { BASE_URL } from '../environment.mjs';
import { mailboxSnapshot,waitForMail,extractVerificationCode } from './mailpit.mjs';
import { challenges,waitJob } from './database.mjs';
export {expect};
export {scenario,password} from './scenario-accounts.mjs';
export const test=base.extend({context:async({context},use)=>{await restrict(context);await use(context);}});
export async function restrict(context){await context.route('**/*',r=>new URL(r.request().url()).origin===BASE_URL?r.continue():r.abort());await context.routeWebSocket('**/*',ws=>ws.close());}
export async function post(context,action,body,scope='BUYER',options={}){
 const prefix=scope==='ADMIN'?'/api/admin':'/api';const c=await context.request.get(prefix+'/auth/context',{maxRedirects:0});assertHttp(c.status(),200,'AUTH_CONTEXT');const {csrf}=await c.json();return context.request.post(prefix+action,{data:body,headers:{origin:BASE_URL,'x-csrf-token':csrf,...options},maxRedirects:0});
}
function assertHttp(actual,wanted,check){if(actual!==wanted)throw new Error(`QA_HTTP ${check} expected=${wanted} actual=${actual}`);}
export async function status(context,action,body,wanted,scope='BUYER',options){assertHttp((await post(context,action,body,scope,options)).status(),wanted,'AUTH_STATUS');}
export async function login(context,a,scope='BUYER',wanted=204){await status(context,'/auth/login',a,wanted,scope);}
export async function uiLogin(page,a,scope='BUYER'){
 await page.goto(scope==='ADMIN'?'/admin/login':'/login');const prefix=scope==='ADMIN'?'#admin-':'#auth-';await page.locator(prefix+'email').fill(a.email);await page.locator(prefix+'password').fill(a.password);await page.locator(scope==='ADMIN'?'[data-admin-login] button[type=submit]':'[data-auth] .auth-form button[type=submit]').click();await expect.poll(()=>new URL(page.url()).pathname).toBe(scope==='ADMIN'?'/admin':'/account');
}
export async function register(page,a){
 const before=await mailboxSnapshot(a.email,'VERIFY_EMAIL');
 await page.goto('/register');
 await page.locator('#auth-email').fill(a.email);
 await page.locator('#auth-password').fill(a.password);
 await page.locator('#auth-confirm').fill(a.password);
 await page.locator('#auth-consent').check();
 await page.locator('[data-auth] .auth-form button[type=submit]').click();
 await expect(page).toHaveURL(BASE_URL+'/verify-contact');
 const [challenge]=await challenges(a.email,'VERIFY_EMAIL');
 expect(Boolean(challenge)).toBe(true);
 return {before,challenge};
}
export async function verify(page,a,code){await page.locator('#auth-email').fill(a.email);await page.locator('#auth-code').fill(code);await page.locator('[data-auth] .auth-form button[type=submit]').click();await expect(page.getByRole('heading',{name:'Почта подтверждена'})).toBeVisible();await expect(page.locator('[data-auth-content]')).not.toContainText(/\bnull\b/);}
export async function registered(page,a){const {before,challenge}=await register(page,a);const mail=await waitForMail(a.email,'VERIFY_EMAIL',before);await waitJob(a.email,challenge.id,j=>j.status==='SENT');await verify(page,a,extractVerificationCode(mail));return a;}
export async function fresh(browser,fn){const c=await browser.newContext({baseURL:BASE_URL,serviceWorkers:'block'});try{await restrict(c);return await fn(c);}finally{await c.close();}}
