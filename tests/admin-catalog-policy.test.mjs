import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify,nextStatus,CatalogConflict,same,assertDirectoryDeletable,assertProductDeletable } from '../services/admin-catalog-policy.js';
import { project,createCatalog,publicImagePath } from '../services/catalog.service.js';
import { catalogTabKey } from '../site/js/catalog-model.js';

test('06.4: slug and lifecycle rules',()=>{
  assert.equal(slugify('Золотое кольцо с бриллиантом'), 'zolotoe-koltso-s-brilliantom');
  assert.equal(slugify(' Ёж / 123 '),'ezh-123');
  assert.match(slugify('Я'.repeat(200)),/^[a-z0-9-]{1,120}$/);
  assert.equal(nextStatus('DRAFT','publish'),'PUBLISHED');
  assert.equal(nextStatus('PUBLISHED','unpublish'),'DRAFT');
  assert.equal(nextStatus('PUBLISHED','archive'),'ARCHIVED');
  assert.equal(nextStatus('ARCHIVED','restore'),'DRAFT');
  assert.throws(()=>nextStatus('ARCHIVED','publish'),CatalogConflict);
  assert.throws(()=>nextStatus('DRAFT','restore'),CatalogConflict);
  assert.equal(same({a:1,b:[2,3]},{b:[2,3],a:1}),true);
  assert.equal(same({a:1},{a:2}),false);
  assert.equal(same([1,2],[2,1]),false);
  assert.equal(catalogTabKey('/catalog',new URLSearchParams('collection=winter')),'winter');
});
test('06.4: USED item cannot inherit generic product photography',()=>{
  const asset={objectKey:'site/images/products/example.webp',access:'PUBLIC',mimeType:'image/webp'};
  assert.equal(publicImagePath(asset),'/site/images/products/example.webp');
  assert.equal(publicImagePath({...asset,access:'PRIVATE'}),null);
  assert.equal(publicImagePath({...asset,objectKey:'site/images/../secret.webp'}),null);
  const product={slug:'ring',name:'Кольцо',category:{slug:'rings',name:'Кольца'},collections:[],media:[{asset,caption:'Общая'}]};
  const item={sku:'A',condition:'USED',priceKopecks:100n,branch:{publicSlug:'branch'},media:[],stones:[]};
  assert.deepEqual(project(product,item).photos,[]);
  assert.deepEqual(project(product,{...item,condition:'NEW'}).photos,['/site/images/products/example.webp']);
});
test('06.4: query includes published categories, collections and correct condition',async()=>{
  const calls=[];
  const db={product:{findMany:async args=>{calls.push(args);return[];}},branch:{findMany:async()=>[]},category:{findMany:async()=>[]},collection:{findMany:async()=>[]},item:{findMany:async()=>[]}};
  const catalog=createCatalog({$transaction:fn=>fn(db)});
  const result=await catalog.list(new URLSearchParams('collection=history&facets=1'));
  assert.deepEqual(result.products,[]);assert.deepEqual(result.collections,[]);
  assert.equal(calls[0].where.category.status,'PUBLISHED');
  assert.equal(calls[0].where.AND[0].collections.some.collection.status,'PUBLISHED');
  assert.equal(calls[0].where.items.some.condition,'USED');
  await catalog.list(new URLSearchParams('collection=new'));
  assert.equal(calls[1].where.items.some.condition,'NEW');
  assert.equal((await catalog.detail('missing',null)).product,null);
});

test('06.4: only unused custom categories and collections can be deleted',()=>{
 for(const kind of ['category','collection']){
  for(const status of ['DRAFT','PUBLISHED','ARCHIVED']) assert.doesNotThrow(()=>assertDirectoryDeletable(kind,{status,isSystem:false,_count:{products:0}}));
  assert.throws(()=>assertDirectoryDeletable(kind,{isSystem:true,_count:{products:0}}),CatalogConflict);
  assert.throws(()=>assertDirectoryDeletable(kind,{isSystem:false,_count:{products:1}}),CatalogConflict);
 }
 assert.throws(()=>assertDirectoryDeletable('product',{isSystem:false,_count:{products:0}}),CatalogConflict);
});

test('06.5: product deletion only without physical items or customer favorites',()=>{
 for(const status of ['DRAFT','PUBLISHED','ARCHIVED']) assert.doesNotThrow(()=>assertProductDeletable({status,_count:{items:0,favorites:0}}));
 for(const counts of [{items:1,favorites:0},{items:0,favorites:1},{items:1,favorites:1},{}]) assert.throws(()=>assertProductDeletable({_count:counts}),CatalogConflict);
});
