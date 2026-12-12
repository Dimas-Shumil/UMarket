import {test,expect,identity,openRoute,layout} from '../helpers/ui-context.mjs';
import {browserHealth} from '../helpers/browser-health.mjs';
import {BASE_URL} from '../environment.mjs';
import {withViewportPage} from '../helpers/viewport-page.mjs';
import {viewports} from '../ui-matrix.mjs';
const viewport=width=>({width,height:viewports[width][1]});
const browserRoute=(context,width,id,check)=>test.step(`BROWSER_ROUTE_${id}_${width}`,()=>withViewportPage(context,viewport(width),async page=>{
 await check(page);
 // Ensure visible images have actually loaded before the monitor is detached.
 // Off-screen lazy images remain lazy; teardown cancellations are not test failures.
 await expect.poll(()=>page.evaluate(()=>[...document.querySelectorAll('main img')].filter(img=>{
  const r=img.getBoundingClientRect();return (img.currentSrc||img.getAttribute('src'))&&r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight&&getComputedStyle(img).visibility==='visible'&&!img.closest('[hidden],[inert]');
 }).every(img=>img.complete&&img.naturalWidth>0)),{timeout:15000,message:'QA_UI IMAGE_NOT_READY'}).toBe(true);
}));
test('UI:BROWSER_CATALOG',async({context})=>{
 const qa=await identity(context);
 await browserRoute(context,1280,'CATALOG',async page=>{
  await openRoute(page,{id:'CATALOG',path:'/catalog'},qa);
  await expect(page.locator('[data-products] a[href^="/product/"]').first()).toBeVisible();
 });
 await browserRoute(context,1280,'PRODUCT',async page=>{
  await openRoute(page,{id:'PRODUCT',path:'@product'},qa);
  const img=page.locator('.product-gallery img').first();
  await expect.poll(()=>img.evaluate(n=>n.complete&&n.naturalWidth>0)).toBe(true);
 });
});
test('UI:BROWSER_EMPTY',async({page,context})=>{const qa=await identity(context);const health=browserHealth(page);for(const [id,path] of [['CART','/cart'],['FAVORITES','/favorites'],['CHECKOUT','/checkout']]){await openRoute(page,{id,path},qa);await expect(page.locator('main')).toContainText(/корзина пока пуста|избранном пока ничего нет/i);await layout(page);}health.assert();health.dispose();});
test('UI:BROWSER_CATALOG_ERROR',async({page,context})=>{await identity(context);const health=browserHealth(page,{expected:[{path:'/api/catalog',status:503}]});let release;const paused=new Promise(r=>release=r);let requested=false;await page.route(u=>u.origin===BASE_URL&&u.pathname==='/api/catalog',async r=>{requested=true;await paused;await r.fulfill({status:503,contentType:'application/json',body:'{"error":{"code":"QA_UNAVAILABLE"}}'});});try{await page.goto('/catalog',{waitUntil:'domcontentloaded'});await expect.poll(()=>requested).toBe(true);await expect(page.locator('[data-catalog-status]')).toContainText('Загрузка');release();await expect(page.locator('[data-catalog-status]')).toContainText('Не удалось загрузить каталог');await expect(page.locator('[data-catalog-status] button')).toBeVisible();health.assert();}finally{release();health.dispose();}});
test('UI:BROWSER_MISSING_PRODUCT',async({page,context})=>{await identity(context);const path='/product/qa-missing-product-867';const health=browserHealth(page,{expected:[{path,status:404},{path:'/api/catalog/qa-missing-product-867',status:404}]});expect((await page.goto(path)).status()).toBe(404);await expect(page.locator('[data-product-status]')).toContainText('Изделие не найдено');health.assert();health.dispose();});
test('UI:BROWSER_POPULATED_MOCK',async({context})=>{
 const qa=await identity(context);const [one,two]=Object.values(qa.items);const dto=async item=>{const res=await context.request.get('/api/catalog/'+item.slug+'?item='+encodeURIComponent(item.sku));expect(res.status()).toBe(200);return res.json();};
 const first=await dto(one),second=await dto(two),longName='QA — '+('Длинное название ювелирного украшения с камнями и индивидуальными характеристиками ').repeat(3),product={...first.product,name:longName,price:'999999999999',sku:one.sku};
 const rows=[{id:'00000000-0000-4000-8000-000000000001',key:one.sku,product,reason:null},{id:'00000000-0000-4000-8000-000000000002',key:two.sku,product:second.product,reason:null},{id:'00000000-0000-4000-8000-000000000003',key:'QA-UNAVAILABLE',product:null,reason:'Продано'}];
 // Keep mock responses and write guards local to every fresh page.
 for(const width of [1440,390,360])for(const [id,path] of [['FAVORITES','/favorites'],['CART','/cart'],['CHECKOUT','/checkout']]){
  await browserRoute(context,width,id,async page=>{
   await page.route(u=>u.origin===BASE_URL&&u.pathname==='/api/shopping',r=>r.request().method()==='GET'?r.fulfill({json:{cart:rows,favorites:[{id:rows[0].id,key:product.slug,product}],branches:first.branches,total:(BigInt(product.price)+BigInt(second.product.price)).toString(),counts:{cart:3,favorites:1},csrf:null,expiresIn:null}}):r.abort());
   // No real cart/favorite writes. No form submission or quote request.
   await page.route(u=>u.origin===BASE_URL&&(/^\/api\/(shopping\/|orders(?:\/|$)|checkout\/)/.test(u.pathname)),r=>r.request().method()==='GET'?r.fallback():r.abort());
   await openRoute(page,{id:'MOCK',path},qa);
   await expect(page.locator('main')).toContainText(longName.trim());
   if(id==='CHECKOUT'){
    await expect(page.locator('#checkout-form')).toBeVisible();
    await page.locator('input[name=method][value=delivery]').check();
    await expect(page.locator('[data-delivery]')).toBeVisible();
    await expect(page.locator('[data-blocked]')).toBeVisible();
   }
   await layout(page);
  });
 }
});
test('UI:BROWSER_HISTORY_REAL',async({context})=>{
 const {historicalCase}=await import('../helpers/ui-history.mjs');const {login}=await import('../helpers/auth.mjs');
 const h=await historicalCase();await login(context,h.credentials);const qa=await identity(context);
 const r=await context.request.get('/api/account/collection');expect(r.status()).toBe(200);const data=await r.json();const purchase=data.rows.find(p=>p.source?.id===h.orderId);expect(Boolean(purchase)).toBe(true);
 for(const width of [1440,390,360])for(const [id,path] of [['ACCOUNT_ORDERS','/account/orders'],['ACCOUNT_ORDER_DETAIL','/account/orders/'+h.orderId],['ACCOUNT_COLLECTION','/account/collection'],['ACCOUNT_COLLECTION_DETAIL','/account/collection/'+purchase.id],['ACCOUNT_DOCUMENTS','/account/documents']]){
  await browserRoute(context,width,id,async page=>{
   await openRoute(page,{id,path},qa);
   if(id==='ACCOUNT_COLLECTION_DETAIL')await expect(page.locator('.account-live-section')).toContainText(purchase.snapshot.name);
   if(id==='ACCOUNT_DOCUMENTS')await expect(page.locator('.account-live-section').getByRole('link',{name:/ТЕСТОВЫЙ ДОКУМЕНТ/}).first()).toBeVisible();
   await layout(page);
  });
 }
});
