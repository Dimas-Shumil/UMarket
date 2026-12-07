import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, readFile } from 'node:fs/promises';
import { createApp } from '../app.js';
import { catalogPreview, previewProducts } from '../services/catalog-preview.service.js';
import { categories, selectProducts, safeCatalogReturn, catalogTabKey, catalogTabDestination } from '../site/js/catalog-model.js';
const env = {NODE_ENV:'development',APP_URL:'http://localhost:3000',PORT:3000,TRUST_PROXY:0,LOG_LEVEL:'silent'};
async function serve(t,mode='development') {
  const server=createApp({env:{...env,NODE_ENV:mode,CATALOG_DEMO:true,APP_URL:mode==='production'?'https://shop.example':env.APP_URL},probe:async()=>1,catalog:{
    list: () => ({ demo:false, ready:true, products:[], branches:[] }),
    detail: () => ({ demo:false, product:null, branches:[], related:[], alternative:false }),
  }}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  return path=>fetch('http://127.0.0.1:'+server.address().port+path);
}
test('development catalog routes and product status',async t=>{
  const request=await serve(t);
  for(const path of ['/catalog','/collections','/exclusive','/history','/gifts','/catalog?category=rings&min=30000']){
    const r=await request(path);assert.equal(r.status,200,path);assert.match(await r.text(),/data-products/);
  }
  for(const path of ['/favorites','/cart']){const r=await request(path);assert.equal(r.status,200,path);assert.match(await r.text(),/data-shopping-page/);}
  const r=await request('/api/catalog');assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');const data=await r.json();assert.equal(data.demo,true);assert.equal(data.products.length,previewProducts.length);
  for(const p of data.products){const r=await request('/api/catalog/'+p.slug);assert.equal(r.status,200);assert.equal((await r.json()).product.sku,p.sku);}
  const p=await request('/product/honey-ring');assert.equal(p.status,200);assert.match(await p.text(),/data-product-status/);
  const missing=await request('/product/nonexistent');assert.equal(missing.status,404);assert.match(await missing.text(),/data-product-status/);
  const api=await request('/api/catalog/nonexistent');assert.equal(api.status,404);assert.equal((await api.json()).product,null);
});
test('fixtures and all fake prices and availability are unavailable outside development',async t=>{
  for(const mode of ['production','test',undefined]){
    assert.deepEqual(catalogPreview({NODE_ENV:mode}),{demo:false,ready:false,products:[],branches:[]});
  }
  const request=await serve(t,'production');const response=await request('/api/catalog');const data=await response.json();assert.deepEqual(data,{demo:false,ready:true,products:[],branches:[]});
  const product=await request('/api/catalog/honey-ring');assert.equal(product.status,404);assert.equal((await product.json()).product,null);assert.equal((await request('/product/honey-ring')).status,404);
  const home=await (await request('/')).text();assert.doesNotMatch(home,/href="\/product\//);
});
test('demo data covers every category, has unique article IDs and existing images',async()=>{
  assert.equal(new Set(previewProducts.map(p=>p.sku)).size,previewProducts.length);assert.equal(new Set(previewProducts.map(p=>p.slug)).size,previewProducts.length);
  for(const category of Object.keys(categories))assert.ok(previewProducts.some(p=>p.category===category),category);
  for(const p of previewProducts){assert.match(p.sku,/^DEMO-/);if(p.price!==null)assert.ok(Number.isInteger(p.price)&&p.price>=0);assert.ok(!p.documents?.length);for(const photo of p.photos)await access(new URL('..'+photo,import.meta.url));if(p.condition==='used')assert.ok(p.defects&&p.completeness&&p.conditionDescription);}
});
test('URL category, metal, insertion, size, price, weight, availability and search combine',()=>{
  const p=new URLSearchParams({category:'rings',metal:'Золото',color:'Жёлтый',fineness:'585',stones:'Бриллианты',size:'17',min:'85000',max:'90000',weightMin:'4',weightMax:'5',branch:'demo-1',condition:'new',q:'геометрическим'});
  assert.deepEqual(selectProducts(previewProducts,p).map(p=>p.slug),['honey-ring']);
  assert.equal(selectProducts(previewProducts,new URLSearchParams({q:'not-a-product'})).length,0);
  assert.equal(selectProducts(previewProducts,new URLSearchParams({min:'90000',max:'100'})).length,0);
  assert.equal(selectProducts(previewProducts,new URLSearchParams({min:'invalid'})).length,0);
});
test('themed routes and price sorting leave missing prices last',()=>{
  for(const [path,group] of [['/history','history'],['/exclusive','exclusive'],['/gifts','gifts']]){const results=selectProducts(previewProducts,new URLSearchParams(),path);assert.ok(results.length);assert.ok(results.every(p=>p.collections.includes(group)));}
  for(const sort of ['price-asc','price-desc']){const result=selectProducts(previewProducts,new URLSearchParams({sort}));const priced=result.filter(p=>p.price!=null).map(p=>p.price);assert.deepEqual(priced,[...priced].sort((a,b)=>(a-b)*(sort==='price-asc'?1:-1)));assert.equal(result.at(-1).price,null);}
});
test('catalog return cannot redirect outside storefront',()=>{
  assert.equal(safeCatalogReturn('/catalog?category=rings&sort=name'),'/catalog?category=rings&sort=name');
  for(const bad of ['https://other.invalid/catalog','//other.invalid/catalog','/admin','javascript:alert(1)','/\\other.invalid/catalog'])assert.equal(safeCatalogReturn(bad),'/catalog');
});
test('home links cover the categories and exclusive showcase data matches',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  for(const id of Object.keys(categories))assert.ok(html.includes('href="/catalog?category='+id+'"'));
  for(const [,slug] of html.matchAll(/data-jewel="([^"]+)"/g))assert.ok(previewProducts.some(p=>p.slug===slug&&p.collections.includes('exclusive')),slug);
  for(const [,slug] of html.matchAll(/data-preview-product="([^"]+)"/g))assert.ok(previewProducts.some(p=>p.slug===slug&&p.collections.includes('new')),slug);
});

test('catalog tabs preserve filters and view, remove old collection and identify active route',()=>{
  const current=new URL('https://shop.example/catalog?collection=new&category=rings&view=compact');
  const dest=catalogTabDestination(current,new URL('/exclusive',current));
  assert.equal(dest,'/exclusive?category=rings&view=compact');
  const exclusive=new URL(dest,current);
  assert.equal(catalogTabKey(exclusive.pathname,exclusive.searchParams),'exclusive');
  assert.ok(selectProducts(previewProducts,exclusive.searchParams,exclusive.pathname).every(p=>p.category==='rings'&&p.collections.includes('exclusive')));
  assert.equal(catalogTabDestination(exclusive,new URL('/catalog?collection=new',current)),'/catalog?category=rings&view=compact&collection=new');
  assert.equal(catalogTabDestination(exclusive,new URL('/catalog',current)),'/catalog?category=rings&view=compact');
  assert.equal(catalogTabKey('/collections',new URLSearchParams()),'collections');
  assert.equal(catalogTabKey('/catalog',new URLSearchParams()),'all');
});
