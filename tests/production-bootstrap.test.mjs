import test from 'node:test';
import assert from 'node:assert/strict';
import { productionTarget, assertProductionTarget } from '../services/bootstrap-target.js';
import { demoProducts, demoAssets, seedDemoCatalog, removeDemoCatalog, marker } from '../services/demo-catalog-bootstrap.js';
const env = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://umarket:secret@127.0.0.1:5432/jewelry_market?schema=public' };
const target = { name:'jewelry_market', username:'umarket', address:'127.0.0.1', port:5432, schema:'public' };
test('production target rejects test, development, remote, wrong database/schema and connection overrides', async () => {
  assert.deepEqual(productionTarget(env), { name: 'jewelry_market', user: 'umarket', port: 5432 });
  for (const NODE_ENV of ['test','development']) assert.equal(productionTarget({...env,NODE_ENV}), null);
  for (const DATABASE_URL of [env.DATABASE_URL.replace('127.0.0.1','remote.example'),env.DATABASE_URL.replace('jewelry_market?','jewelry_market_test?'),env.DATABASE_URL.replace('schema=public','schema=other'),env.DATABASE_URL+'&host=remote',env.DATABASE_URL+'&schema=public']) assert.equal(productionTarget({...env,DATABASE_URL}), null);
  assert.deepEqual(await assertProductionTarget({$queryRaw:async()=>[target]},env), productionTarget(env));
  for (const change of [{name:'other'},{username:'postgres'},{address:'10.0.0.1'},{port:5433},{schema:'other'}]) await assert.rejects(assertProductionTarget({$queryRaw:async()=>[{...target,...change}]},env), /PRODUCTION_TARGET/);
});
test('demo definitions are unique, priced in kopecks, and all source photos exist', async () => {
  assert.equal(demoProducts.length,20);
  assert.equal(new Set(demoProducts.map(p=>p.slug)).size,20);
  assert.equal(new Set(demoProducts.map(p=>p.sku)).size,20);
  assert.equal(new Set(demoProducts.map(p=>p.category)).size,9);
  assert.ok(demoProducts.every(p=>Number.isSafeInteger(p.price)&&p.price>0&&p.slug.startsWith('demo-showcase-')&&p.sku.startsWith('SHOWCASE-')));
  const assets=await demoAssets();
  assert.equal(assets.size,23);
  assert.ok([...assets.values()].every(a=>a.sizeBytes>0n&&a.checksum.length===64&&a.access==='PUBLIC'));
});
function fakeDb({existing=false, nonempty=false}={}) {
  const state={products:[], items:[], productMedia:[], itemMedia:[], marked:existing};
  const tx={
    $queryRaw:async()=>[],
    infrastructureMarker:{findUnique:async()=>state.marked?{key:marker}:null,create:async()=>{state.marked=true;},delete:async()=>{state.marked=false;}},
    branch:{findMany:async()=>['piryatinskaya','chertygasheva','nekrasova','torgovaya'].map(code=>({id:code,code:'abakan-'+code}))},
    category:{findMany:async()=>[...new Set(demoProducts.map(p=>p.category))].map(slug=>({slug,id:slug}))},
    collection:{findMany:async()=>[...new Set(demoProducts.flatMap(p=>p.collections))].map(slug=>({slug,id:slug}))},
    product:{count:async()=>nonempty?1:state.products.length,create:async({data})=>{const x={...data,id:data.slug,version:1};state.products.push(x);return x;},findMany:async()=>state.products.map(p=>({...p,items:state.items.filter(i=>i.productId===p.id)})),delete:async({where})=>{state.products=state.products.filter(p=>p.id!==where.id);}},
    item:{count:async()=>state.items.length,create:async({data})=>{const x={...data,id:data.sku,version:1};state.items.push(x);return x;},delete:async({where})=>{state.items=state.items.filter(i=>i.id!==where.id);}},
    asset:{upsert:async({create})=>({...create,id:create.objectKey})},
    productCollection:{create:async()=>{},deleteMany:async()=>{}},
    productMedia:{create:async({data})=>state.productMedia.push(data),deleteMany:async()=>{}},
    itemMedia:{create:async({data})=>state.itemMedia.push(data),deleteMany:async()=>{}},
    itemStone:{deleteMany:async()=>{}},
  };
  return {state,db:{$transaction:async(fn,opts)=>{assert.equal(opts.isolationLevel,'Serializable');return fn(tx);}}};
}
test('seed creates a single real item per demo card, used photos and four branches, repeat is a no-op',async()=>{
  const {state,db}=fakeDb();
  assert.equal(await seedDemoCatalog(db),20);
  assert.equal(state.products.length,20);assert.equal(state.items.length,20);
  assert.equal(state.productMedia.length,23);assert.equal(state.itemMedia.length,2);
  assert.equal(new Set(state.items.map(i=>i.branchId)).size,4);
  assert.ok(state.items.every(i=>i.status==='AT_BRANCH'&&i.priceKopecks>0n));
  assert.equal(await seedDemoCatalog(db),0);
  assert.equal(await removeDemoCatalog(db),20);
  assert.equal(state.products.length,0);assert.equal(state.items.length,0);
  assert.equal(await removeDemoCatalog(db),0);
});
test('seed refuses populated catalog; remove refuses changed demo records',async()=>{
  const {db,state}=fakeDb({nonempty:true});
  await assert.rejects(seedDemoCatalog(db),/DEMO_NOT_EMPTY/);assert.equal(state.products.length,0);
  const other=fakeDb();await seedDemoCatalog(other.db);other.state.products[0].version=2;
  await assert.rejects(removeDemoCatalog(other.db),/DEMO_CHANGED/);
  assert.equal(other.state.products.length,20);
});
