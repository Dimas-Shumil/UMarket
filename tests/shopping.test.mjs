import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {normalizeState,changeState,createShoppingState,cartSummary,canAdd,STORAGE_KEY} from '../site/js/shopping-state.js';
import {previewProducts} from '../services/catalog-preview.service.js';
import {safeCatalogReturn} from '../site/js/catalog-model.js';
const ring=previewProducts.find(p=>p.slug==='honey-ring');
const earrings=previewProducts.find(p=>p.slug==='hoop-earrings');
test('shopping: duplicates, malformed IDs and independent lists',()=>{
 let s=normalizeState({favorites:['honey-ring','honey-ring',null,'<script>'],cart:['hoop-earrings']});
 assert.deepEqual(s,{favorites:['honey-ring'],cart:['hoop-earrings']});
 s=changeState(s,'cart','honey-ring','add');s=changeState(s,'cart','honey-ring','add');
 assert.deepEqual(s.cart,['hoop-earrings','honey-ring']);assert.deepEqual(s.favorites,['honey-ring']);
 s=changeState(s,'favorites','honey-ring','toggle');assert.deepEqual(s.favorites,[]);assert.equal(s.cart.length,2);
});
test('shopping: persistence, refresh across instances and storage failure',()=>{
 const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
 const a=createShoppingState(storage),b=createShoppingState(storage);a.change('cart','honey-ring','add');b.refresh();assert.deepEqual(b.get().cart,['honey-ring']);
 b.change('favorites','hoop-earrings','add');assert.deepEqual(a.get().favorites,['hoop-earrings']);
 assert.deepEqual(JSON.parse(map.get(STORAGE_KEY)),{cart:['honey-ring'],favorites:['hoop-earrings']});
 const fallback=createShoppingState({getItem(){throw Error('disabled');}});fallback.change('cart','honey-ring','add');assert.equal(fallback.persistent,false);assert.deepEqual(fallback.get().cart,['honey-ring']);
});
test('shopping: totals use integer API prices and exclude unavailable items',()=>{
 assert.ok(canAdd(ring));assert.ok(canAdd(earrings));assert.ok(!canAdd({...ring,price:null}));assert.ok(!canAdd({...ring,branches:[]}));
 const summary=cartSummary(['honey-ring','hoop-earrings','missing','honey-ring'],previewProducts);
 assert.equal(summary.total,13150000);assert.equal(summary.blocked,1);assert.equal(summary.items.length,3);
});
test('shopping: allow only safe return destinations and shared buyer documents',async()=>{
 assert.equal(safeCatalogReturn('/favorites'),'/favorites');assert.equal(safeCatalogReturn('/cart'),'/cart');assert.equal(safeCatalogReturn('https://outside.invalid/cart'),'/catalog');
 for(const name of ['favorites','cart','index','catalog','product']){
  const html=await readFile(new URL('../public/'+name+'.html',import.meta.url),'utf8');
  assert.match(html,/href="\/favorites" data-shopping-nav="favorites"/);assert.match(html,/href="\/cart" data-shopping-nav="cart"/);assert.match(html,/\/site\/css\/cart.min.css/);
  if(['favorites','cart'].includes(name))assert.match(html,/data-shopping-page/);
 }
});
