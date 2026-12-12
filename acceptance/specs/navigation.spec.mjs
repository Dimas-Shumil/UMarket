import {test,expect,identity,openRoute} from '../helpers/ui-context.mjs';
import {publicRoutes,adminRoutes,accountRoutes} from '../ui-matrix.mjs';
import {BASE_URL} from '../environment.mjs';
async function links(page,context,known){
 const urls=await page.locator('a[href]').evaluateAll(nodes=>nodes.filter(n=>!n.closest('[hidden],[inert]')&&n.getAttribute('href')!=='#').map(n=>n.href));
 const paths=new Set();for(const href of urls){const u=new URL(href);if(u.origin!==BASE_URL){expect(['https:','mailto:','tel:'].includes(u.protocol),'QA_UI EXTERNAL_LINK').toBe(true);continue;}
  if(u.pathname===new URL(page.url()).pathname&&u.hash){expect(await page.evaluate(id=>!!document.getElementById(id),decodeURIComponent(u.hash.slice(1))),'QA_UI MISSING_ANCHOR').toBe(true);continue;}
  if(known.has(u.pathname)||/^\/product\/[a-z0-9-]+$/.test(u.pathname))paths.add(u.pathname+u.search);
  else throw new Error('QA_UI UNKNOWN_ROUTE');
 }
 for(const path of paths){const r=await context.request.get(path,{maxRedirects:0});expect([200,301,302].includes(r.status()),'QA_UI LINK_STATUS').toBe(true);if([301,302].includes(r.status())){const next=new URL(r.headers().location,BASE_URL);expect(next.origin===BASE_URL&&known.has(next.pathname),'QA_UI REDIRECT_TARGET').toBe(true);}}
}
const common=new Set([...publicRoutes,...accountRoutes,...adminRoutes].map(r=>r.path).filter(p=>!p.startsWith('@')).concat(['/delivery-terms','/admin/login','/admin/forgot-password','/admin/reset-password','/admin/accept-invitation','/account/notifications']));
test('UI:NAV_PUBLIC',async({page,context})=>{const qa=await identity(context);await openRoute(page,{id:'HOME',path:'/'},qa);await links(page,context,common);const partner=page.locator('a[href="https://lombard-market.ru/"]');expect(await partner.count()).toBeGreaterThan(0);});
test('UI:NAV_HISTORY',async({page,context})=>{const qa=await identity(context);await openRoute(page,{id:'HOME',path:'/'},qa);await openRoute(page,{id:'CATALOG',path:'/catalog'},qa);await openRoute(page,{id:'PRODUCT',path:'@product'},qa);await page.goBack();await expect(page).toHaveURL(BASE_URL+'/catalog');await page.goForward();await expect(page.locator('.product-sku')).toBeVisible();await page.reload();await expect(page.locator('.product-sku')).toBeVisible();expect((await context.request.get('/qa-missing-route',{maxRedirects:0})).status()).toBe(404);});
test('UI:NAV_ACCOUNT',async({page,context})=>{const qa=await identity(context,'BUYER');await openRoute(page,{id:'ACCOUNT',path:'/account'},qa);await links(page,context,common);});
test('UI:NAV_ADMIN',async({page,context})=>{const qa=await identity(context);const denied=await context.request.get('/admin/orders',{maxRedirects:0});expect(denied.status()).toBe(302);expect(denied.headers().location).toBe('/admin/login');await identity(context,'ADMIN');await openRoute(page,{id:'ADMIN',path:'/admin'},qa);await links(page,context,common);});
