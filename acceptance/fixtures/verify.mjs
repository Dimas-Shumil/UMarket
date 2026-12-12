import assert from 'node:assert/strict';
import { verifyAccounts } from './accounts.mjs';
import { verifyAsset } from './media.mjs';
import { mediaStorage } from '../../lib/media-storage.js';
import { validateIntake } from '../../services/item-policy.js';
import { createCatalog } from '../../services/catalog.service.js';
export async function hasActivity(db,defs){
  const ids=defs.items.map(x=>x.id);
  return (await db.item.count({where:{id:{in:ids},OR:[{status:{not:'AT_BRANCH'}},{reservations:{some:{}}},{transfers:{some:{}}},{orderItems:{some:{}}},{offlineSale:{isNot:null}},{fittings:{some:{}}},{consultations:{some:{}}},{cartLines:{some:{}}}]}}))>0;
}
export async function verifyRun(db,env,defs,base){
  const accounts=await verifyAccounts(db,defs.runId,base);return verifyCatalogFixtures(db,env,defs,base,accounts);
}
export async function verifyCatalogFixtures(db,env,defs,base,accounts={}){
  const storage=mediaStorage(env),catalog=createCatalog(db);
  const products=await db.product.findMany({where:{id:{in:defs.products.map(p=>p.id)}},include:{collections:true,category:true,_count:{select:{items:true,favorites:true}}}});
  assert.equal(products.length,defs.products.length);
  for(const p of defs.products){const r=products.find(x=>x.id===p.id);assert.ok(r&&r.slug===p.slug&&r.name===p.name&&r.status==='PUBLISHED'&&r.version===2&&r.categoryId===base.category[p.category]&&r.category.status==='PUBLISHED'&&r._count.items===defs.items.filter(x=>x.productId===p.id).length&&r._count.favorites===0,`QA model ${p.alias}`);assert.deepEqual(r.collections.map(x=>x.collectionId).sort(),p.collections.map(c=>base.collection[c]).sort());}
  const items=await db.item.findMany({where:{id:{in:defs.items.map(i=>i.id)}},include:{branch:true,product:{include:{category:true,media:{include:{asset:true}}}},stones:true,prices:true,media:{include:{asset:true}},documents:{include:{asset:true}},reservations:true,transfers:true,orderItems:true,offlineSale:true,fittings:true,consultations:true,cartLines:true}});
  assert.equal(items.length,defs.items.length);assert.equal(await db.item.count({where:{sku:{endsWith:`-${defs.runId.toUpperCase()}`}}}),defs.items.length);
  const assets=new Set(),mapped={};
  for(const i of defs.items){
    const r=items.find(x=>x.id===i.id);
    assert.ok(r&&r.sku===i.sku&&r.productId===i.productId&&r.branchId===base.branchIds[i.branch]&&r.branch.active&&r.status==='AT_BRANCH'&&r.condition===i.condition&&r.version===5&&r.receivedAt&&r.receivedById===base.ownerEmployeeId&&r.currency==='RUB'&&r.priceKopecks===BigInt(i.priceKopecks)&&r.uin===null&&r.metal===i.metal&&r.color===i.color&&r.fineness===i.fineness&&Number(r.weightGrams)===Number(i.weightGrams)&&Number(r.sizeValue)===Number(i.sizeValue)&&r.sizeUnit===i.sizeUnit&&r.defects===i.defects&&r.conditionDescription===(i.condition==='USED'?'Тестовое бывшее в употреблении изделие':null)&&r.completeness==='Тестовая упаковка',`QA item ${i.alias}`);
    assert.ok(!r.reservations.length&&!r.transfers.length&&!r.orderItems.length&&!r.offlineSale&&!r.fittings.length&&!r.consultations.length&&!r.cartLines.length,`QA used ${i.alias}`);
    assert.equal(r.stones.length,i.stones.length);for(const [n,s] of i.stones.entries()){assert.equal(r.stones[n].kind,s.kind);assert.equal(Number(r.stones[n].carats),Number(s.carats));assert.equal(r.stones[n].quantity,s.quantity);}
    assert.equal(r.prices.length,2);assert.deepEqual(r.prices.map(x=>x.priceKopecks.toString()).sort(),[i.oldPriceKopecks,i.priceKopecks].sort());assert.ok(r.prices.every(x=>x.actorId===base.ownerEmployeeId&&x.currency==='RUB'));
    assert.equal(r.media.length,i.photos);assert.equal(r.documents.length,Number(i.document));validateIntake(r);
    for(const link of [...r.media,...r.documents]){assert.ok(!assets.has(link.assetId));assets.add(link.assetId);await verifyAsset(storage,link.asset);}
    assert.ok(r.media.every(m=>m.kind==='photo'));assert.ok(r.documents.every(m=>m.kind==='qa-description'&&m.caption.includes('НЕ ЯВЛЯЕТСЯ СЕРТИФИКАТОМ')));
    const p=defs.products.find(x=>x.id===i.productId),data=await catalog.detail(p.slug,i.sku,{related:false});assert.ok(data.demo===false&&data.product?.itemId===i.id&&data.product.photos.length===i.photos,`QA catalog ${i.alias}`);
    mapped[i.alias]={id:i.id,sku:i.sku,productId:i.productId,slug:p.slug,branchId:r.branchId,photos:r.media.sort((a,b)=>a.position-b.position).map(m=>m.assetId),documents:r.documents.map(m=>m.assetId)};
  }
  return {version:1,runId:defs.runId,branches:base.branchIds,consentId:base.consentId,accounts,products:Object.fromEntries(defs.products.map(p=>[p.alias,{id:p.id,slug:p.slug}])),items:mapped,counts:{branches:4,employees:7,buyers:6,products:products.length,items:items.length,photos:defs.items.reduce((n,i)=>n+i.photos,0),documents:defs.items.filter(i=>i.document).length}};
}
