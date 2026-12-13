import test from 'node:test';
import assert from 'node:assert/strict';
import { demoAssets, demoProducts, marker, seedDemoCatalog } from '../services/demo-catalog-bootstrap.js';
import { showcaseProducts, showcaseMarker, replaceDemoShowcase, removeDemoShowcase } from '../services/demo-catalog-showcase.js';

const env = { NODE_ENV:'production', DATABASE_URL:'postgresql://umarket:secret@127.0.0.1:5432/jewelry_market?schema=public' };
const target = { name:'jewelry_market', username:'umarket', address:'127.0.0.1', port:5432, schema:'public' };
function fakeDatabase({targetOverride={}, failCreate=false}={}) {
  const state={products:[], items:[], markers:[], assets:[], productMedia:[], itemMedia:[], groups:[], stones:[]};
  const matches=(value,condition)=>condition===undefined|| (typeof condition==='object'?(condition.in?.includes(value)??!condition.notIn.includes(value)):value===condition);
  const products=where=>state.products.filter(p=>matches(p.slug,where?.slug)&&matches(p.status,where?.status));
  function insert(list,data,id) { const row={...data,id,version:1}; list.push(row);return row; }
  function drop(key,field,expected){state[key]=state[key].filter(x=>x[field]!==expected);}
  const tx={
    $queryRaw:async(strings)=>strings.join('').includes('current_database')?[{...target,...targetOverride}]:[],
    infrastructureMarker:{findUnique:async({where})=>state.markers.includes(where.key)?where:null,create:async({data})=>state.markers.push(data.key),delete:async({where})=>{state.markers=state.markers.filter(k=>k!==where.key);}},
    branch:{findMany:async()=>['piryatinskaya','chertygasheva','nekrasova','torgovaya'].map(code=>({id:code,code:'abakan-'+code}))},
    category:{findMany:async()=>[...new Set([...demoProducts,...showcaseProducts].map(p=>p.category))].map(slug=>({slug,id:slug}))},
    collection:{findMany:async()=>['new','gifts','history','exclusive'].map(slug=>({slug,id:slug}))},
    product:{count:async(args)=>products(args?.where).length,create:async({data})=>{if(failCreate&&data.slug.startsWith('demo-showcase-v2-'))throw new Error('INJECTED');return insert(state.products,data,data.slug);},findMany:async({where})=>products(where).map(p=>({...p,_count:{favorites:p.favorites??0,orderItems:p.orderItems??0},items:state.items.filter(i=>i.productId===p.id).map(i=>({...i,_count:{cartLines:i.cartLines??0,orders:i.orderItems??0},offlineSale:i.offlineSale??null}))})),update:async({where,data})=>{const p=state.products.find(p=>p.id===where.id);assert.equal(p.version,where.version);p.status=data.status;p.version+=data.version.increment;},delete:async({where})=>{const p=state.products.find(p=>p.id===where.id);assert.equal(p.version,where.version);assert.ok(!p.favorites&&!p.orderItems);drop('products','id',where.id);}},
    item:{count:async()=>state.items.length,create:async({data})=>insert(state.items,data,data.sku),delete:async({where})=>{const i=state.items.find(i=>i.id===where.id);assert.equal(i.version,where.version);assert.ok(!i.cartLines&&!i.orderItems);drop('items','id',where.id);}},
    asset:{upsert:async({where,create})=>state.assets.find(a=>a.objectKey===where.objectKey)??insert(state.assets,create,create.objectKey)},
    productCollection:{create:async({data})=>state.groups.push(data),deleteMany:async({where})=>drop('groups','productId',where.productId)},
    productMedia:{create:async({data})=>state.productMedia.push(data),deleteMany:async({where})=>drop('productMedia','productId',where.productId)},
    itemMedia:{create:async({data})=>state.itemMedia.push(data),deleteMany:async({where})=>drop('itemMedia','itemId',where.itemId)},
    itemStone:{deleteMany:async({where})=>drop('stones','itemId',where.itemId)},
  };
  return {state,db:{$transaction:async(fn,options)=>{assert.equal(options.isolationLevel,'Serializable');const snapshot=structuredClone(state);try{return await fn(tx);}catch(e){Object.assign(state,snapshot);throw e;}}}};
}
test('12 distinct cards use all 10 supplied photos, correct category and kopeck price', async()=>{
  assert.equal(showcaseProducts.length,12);
  assert.equal(new Set(showcaseProducts.map(p=>p.sku)).size,12);
  assert.equal(new Set(showcaseProducts.map(p=>p.slug)).size,12);
  assert.equal((await demoAssets(showcaseProducts)).size,10);
  assert.ok(showcaseProducts.every(p=>Number.isSafeInteger(p.price)&&p.price>0&&new Set(p.photos).size===p.photos.length));
  assert.deepEqual([...new Set(showcaseProducts.map(p=>p.category))].sort(),['bracelets','chains','earrings','rings']);
  assert.ok(showcaseProducts.filter(p=>p.category==='rings'&&(p.name.includes('Солитер')||p.name.includes('Сияние'))).every(p=>p.photos.length===2));
});
test('replaces v1 atomically, archives linked cart/favorite cards, creates new catalog once',async()=>{
  const {db,state}=fakeDatabase();
  await seedDemoCatalog(db);
  state.items[0].cartLines=1;
  state.products[1].favorites=1;
  const oldMedia=state.productMedia.filter(p=>p.productId===state.products[0].id).length;
  assert.deepEqual(await replaceDemoShowcase(db,env),{added:12,deleted:18,archived:2});
  assert.equal(state.products.filter(p=>p.status==='PUBLISHED').length,12);
  assert.equal(state.products.filter(p=>p.status==='ARCHIVED').length,2);
  assert.equal(state.items.filter(i=>i.cartLines).length,1);
  assert.equal(state.productMedia.filter(p=>p.productId===demoProducts[0].slug).length,oldMedia);
  assert.ok(!state.markers.includes(marker));assert.ok(state.markers.includes(showcaseMarker));
  assert.equal(new Set(state.items.filter(i=>i.sku.startsWith('SHOWCASE-V2-')).map(i=>i.branchId)).size,4);
  assert.deepEqual(await replaceDemoShowcase(db,env),{added:0,deleted:0,archived:0});
  assert.deepEqual(await removeDemoShowcase(db,env),{deleted:12,archived:0});
  assert.equal(state.products.length,2);
});
test('a changed old card or other published product blocks the replacement',async()=>{
  const {db,state}=fakeDatabase();await seedDemoCatalog(db);
  state.items[3].version=2;const before=structuredClone(state);
  await assert.rejects(replaceDemoShowcase(db,env),/DEMO_CHANGED/);assert.deepEqual(state,before);
  state.items[3].version=1;state.products.push({slug:'real-product',status:'PUBLISHED'});
  const mixed=structuredClone(state);
  await assert.rejects(replaceDemoShowcase(db,env),/DEMO_NOT_EMPTY/);assert.deepEqual(state,mixed);
});
test('write failure restores old catalog and markers; wrong target cannot write',async()=>{
  const {db,state}=fakeDatabase({failCreate:true});await seedDemoCatalog(db);
  const before=structuredClone(state);
  await assert.rejects(replaceDemoShowcase(db,env),/INJECTED/);assert.deepEqual(state,before);
  const wrong=fakeDatabase({targetOverride:{name:'another'}});
  await assert.rejects(replaceDemoShowcase(wrong.db,env),/PRODUCTION_TARGET/);assert.equal(wrong.state.products.length,0);
  await assert.rejects(replaceDemoShowcase(db,{...env,NODE_ENV:'development'}),/PRODUCTION_TARGET/);assert.deepEqual(state,before);
});
test('fresh empty production can initialize v2; a repeated removal is a no-op',async()=>{
  const {db,state}=fakeDatabase();
  assert.deepEqual(await replaceDemoShowcase(db,env),{added:12,deleted:0,archived:0});
  assert.equal(state.products.length,12);
  assert.deepEqual(await removeDemoShowcase(db,env),{deleted:12,archived:0});
  assert.deepEqual(await removeDemoShowcase(db,env),{deleted:0,archived:0});
});
