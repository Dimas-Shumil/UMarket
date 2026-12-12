import {test,expect,identity,openRoute,layout} from '../helpers/ui-context.mjs';
import {browserHealth} from '../helpers/browser-health.mjs';
async function semantics(page){
 await expect(page.locator('html')).toHaveAttribute('lang',/^ru(?:-|$)/);
 await expect(page.getByRole('main')).toHaveCount(1);
 await expect(page.getByRole('heading',{level:1})).toHaveCount(1);
 const missing=await page.locator('main img:not([alt]),main input:not([type=hidden]),main select,main textarea').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length&&!n.closest('[hidden],[inert]')).filter(n=>n.tagName==='IMG'||!(n.labels?.length||n.getAttribute('aria-label')||n.getAttribute('aria-labelledby'))).length);
 expect(missing,'QA_UI MISSING_LABEL').toBe(0);
}
async function dialog(page,trigger,selector){
 const control=page.locator(trigger).filter({visible:true}).first();await expect(control).toBeVisible();await control.focus();await page.keyboard.press('Enter');
 const modal=page.locator(selector);await expect(modal).toBeVisible();await expect(modal).toHaveAccessibleName(/\S/);
 await expect.poll(()=>modal.evaluate(d=>d.contains(document.activeElement))).toBe(true);
 for(let i=0;i<12;i++){await page.keyboard.press('Tab');expect(await modal.evaluate(d=>d.contains(document.activeElement)||document.activeElement===document.body),'QA_UI FOCUS_ESCAPE').toBe(true);}
 await page.keyboard.press('Escape');await expect(modal).not.toBeVisible();await expect(control).toBeFocused();
}
test('UI:A11Y_HOME',async({page,context})=>{const qa=await identity(context);const h=browserHealth(page);await openRoute(page,{id:'HOME',path:'/'},qa);await semantics(page);await page.keyboard.press('Tab');await expect(page.locator('.skip-link')).toBeFocused();await page.keyboard.press('Enter');await expect(page.locator('main')).toBeVisible();await dialog(page,'[data-dialog="search"]','#dialog-search');h.assert();h.dispose();});
test('UI:A11Y_MOBILE',async({page,context})=>{const qa=await identity(context);await page.setViewportSize({width:390,height:844});await openRoute(page,{id:'HOME',path:'/'},qa);await dialog(page,'[data-dialog="menu"]','#dialog-menu');await openRoute(page,{id:'CATALOG',path:'/catalog'},qa);await dialog(page,'[data-open-filters]','#catalog-filter-dialog');await layout(page);});
test('UI:A11Y_PRODUCT',async({page,context})=>{const qa=await identity(context);await page.setViewportSize({width:320,height:568});await openRoute(page,{id:'PRODUCT',path:'@product'},qa);await semantics(page);await dialog(page,'.product-photo','#photo-dialog');await layout(page);});
test('UI:A11Y_FORMS',async({page,context})=>{const qa=await identity(context);for(const path of ['/login','/register','/forgot-password','/admin/login']){await openRoute(page,{id:'FORM',path},qa);await semantics(page);const unnamed=await page.getByRole('button').all();for(const b of unnamed)if(await b.isVisible())await expect(b).toHaveAccessibleName(/\S/);}});
test('UI:A11Y_MOTION',async({page,context})=>{const qa=await identity(context);await page.emulateMedia({reducedMotion:'reduce'});await page.setViewportSize({width:390,height:844});await openRoute(page,{id:'HOME',path:'/'},qa);expect(await page.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);await dialog(page,'[data-dialog="menu"]','#dialog-menu');await layout(page);});
test('UI:A11Y_CONTRAST',async({page,context})=>{const {contrastRatio,solidTextPairs}=await import('../helpers/accessibility.mjs');const qa=await identity(context);for(const [route,path] of [['LOGIN','/login'],['DELIVERY','/delivery'],['CATALOG','/catalog']]){await openRoute(page,{id:route==='CATALOG'?'CATALOG':'FORM',path},qa);await expect(page.getByRole('heading',{level:1})).toBeVisible();const pairs=await solidTextPairs(page);expect(pairs.length,'QA_UI CONTRAST_COVERAGE route='+route).toBeGreaterThan(0);expect(pairs.every(p=>contrastRatio(p.fg,p.bg)+0.001>=p.min),'QA_UI CONTRAST route='+route).toBe(true);} });
