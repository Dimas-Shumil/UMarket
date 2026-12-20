import {expect,login,test} from './auth.mjs';
import {fixtureContext} from './fixture-context.mjs';
import {routePath,viewports} from '../ui-matrix.mjs';
import {withViewportPage} from './viewport-page.mjs';
export {test,expect};
export async function identity(context,scope){const qa=await fixtureContext();if(scope==='ADMIN')await login(context,qa.credentials('OWNER'),'ADMIN');if(scope==='BUYER')await login(context,qa.credentials('CUSTOMER-A'));return qa;}
export async function ready(page,id){
 await expect(page.locator('main')).toBeVisible();
 if(id==='PRODUCT')await expect(page.locator('.product-sku')).toBeVisible();
 if(['CATALOG','COLLECTIONS','EXCLUSIVE','HISTORY','GIFTS'].includes(id)){await expect(page.locator('[data-catalog-status]')).not.toContainText('Загрузка');await expect(page.locator('[data-products]')).not.toHaveAttribute('aria-busy','true');await expect(page.locator('[data-catalog-status]')).not.toContainText(/Загрузка|Не удалось/);}
 if(id.startsWith('ACCOUNT')){await expect(page.locator('[data-account-layout]')).toBeVisible();await expect(page.locator('.account-live-section')).toBeVisible();}
 await expect.poll(()=>page.locator('main [role=status]').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length&&!n.closest('[hidden]')).some(n=>/^Загрузка/.test(n.textContent.trim()))),{timeout:15000}).toBe(false);
 if(id.startsWith('ACCOUNT'))await expect(page.locator('.account-live-section')).not.toContainText('Повторить');
 if(id==='ADMIN_FINANCES'){await expect(page.locator('#finance-content')).toBeVisible();await expect(page.locator('#finance-status')).not.toContainText(/Не удалось|Ошибка/);}
 if(['ADMIN','ADMIN_EMPLOYEES'].includes(id))await expect(page.locator('[data-admin-content]')).toBeVisible();
 if(['ADMIN_PRODUCT_EDIT','ADMIN_PRODUCTS_NEW'].includes(id))await expect(page.locator('#editor')).toBeVisible();
 if(id==='CHECKOUT')await expect(page.locator('[data-checkout-empty]')).toBeVisible();
 if(id==='CART'||id==='FAVORITES')await expect(page.locator('main')).toContainText(/корзина пока пуста|избранном пока ничего нет/i);
 await page.evaluate(async()=>{await document.fonts.ready;});
}
export async function openRoute(page,row,qa){const url=routePath(row,qa);const response=await page.goto(url,{waitUntil:'load'});expect(response?.status()).toBe(200);expect(new URL(page.url()).pathname).toBe(new URL(url,'http://127.0.0.1:3001').pathname);await ready(page,row.id);}
export async function layout(page){
 const result=await page.evaluate(()=>{
  const width=document.documentElement.clientWidth,visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible'&&!e.closest('[hidden],[inert]');
  const overflow=document.documentElement.scrollWidth>width+2;
  // Ignore intentionally horizontally scrollable ancestors, but not clipped controls in main.
  const withinScroller=e=>{for(let p=e.parentElement;p&&p!==document.body&&p!==document.documentElement;p=p.parentElement){const s=getComputedStyle(p);if(['auto','scroll'].includes(s.overflowX)&&p.scrollWidth>p.clientWidth+2)return true;}return false;};
  const controls=[...document.querySelectorAll('main button,main input:not([type=hidden]),main select,main textarea,main a[href],dialog[open] button,dialog[open] input')].filter(visible).filter(e=>!withinScroller(e));
  return {overflow,controlsOutside:controls.some(e=>{const r=e.getBoundingClientRect();return r.width>0&&(r.left< -2||r.right>width+2);})};
 });
 expect(result.overflow,'QA_UI DOCUMENT_OVERFLOW').toBe(false);expect(result.controlsOutside,'QA_UI CONTROL_OVERFLOW').toBe(false);
}
export async function responsiveTest({context},row,scope){
 const qa=await identity(context,scope);
 for(const width of row.widths){
  await test.step('VIEWPORT_'+width,async()=>{
   const [w,h]=viewports[width];
   await withViewportPage(context,{width:w,height:h},async page=>{
    await openRoute(page,row,qa);
    await layout(page);
    if(row.id==='ADMIN_FINANCES'&&width===1440){
     await expect(page.locator('#finance-content')).toContainText('Тип и состояние фильтруют список операций');
     await expect(page.locator('#finance-status')).toHaveText('');
     await page.getByLabel('Контур').selectOption('LIVE');
     await page.getByRole('button',{name:'Применить'}).click();
     await expect(page.locator('#finance-content')).toContainText('За выбранный период операций нет.');
     await expect(page.locator('#finance-status')).toHaveText('');
     await page.getByRole('button',{name:'Операции',exact:true}).click();
     await expect(page.locator('#finance-content')).toContainText('Страница 1');
     await expect(page.locator('#finance-status')).toHaveText('');
     await page.getByRole('button',{name:'Проблемы',exact:true}).click();
     await expect(page.getByRole('heading',{name:'Зафиксированные расхождения'})).toBeVisible();
     await expect(page.locator('#finance-status')).toHaveText('');
     await page.getByRole('button',{name:'История',exact:true}).click();
     await expect(page.getByRole('heading',{name:'Запуски'})).toBeVisible();
     await expect(page.locator('#finance-status')).toHaveText('');
     await page.getByRole('button',{name:'Сводка',exact:true}).click();
     await expect(page.locator('#finance-content')).toContainText('За выбранный период операций нет.');
     await expect(page.locator('#finance-status')).toHaveText('');
    }

    if(scope==='BUYER'){
     if (w <= 700) {
      await page.locator('.mobile-navigation [data-account-nav]').click();
      const menu=page.getByRole('dialog',{name:'Разделы личного кабинета'});
      await expect(menu.getByRole('link',{name:'Мои заказы'})).toBeVisible();
      await menu.getByRole('button',{name:'Закрыть'}).click();
     } else await expect(page.locator('[data-account-nav-panel] a[href="/account/orders"]')).toBeVisible();
     const escaped=await page.locator('.account-live-section .product-action__fill').evaluateAll(nodes=>
      nodes.some(fill=>fill.getClientRects().length&&fill.offsetParent!==fill.parentElement));
     expect(escaped,'QA_UI BUTTON_FILL_CONTAINMENT').toBe(false);
    }
   });
  });
 }
}
