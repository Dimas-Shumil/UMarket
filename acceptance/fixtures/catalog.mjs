import { createItem, priceItem, itemRevision } from '../../controllers/admin-items.controller.js';
import { schemas } from '../../controllers/admin-catalog.controller.js';
import { changeCatalog } from '../../services/admin-catalog.service.js';
import { changeItem } from '../../services/inventory.service.js';
import { createMediaService } from '../../services/media.service.js';
import { issueSession } from '../../services/account-session.service.js';
import { security } from '../../config/auth.js';
import { fixtureId } from './definitions.mjs';
import { attachFixtureMedia } from './media.mjs';
export async function createCatalogFixtures(db,env,defs,base,guard){
  const {runId}=defs,requestId=`qa:${runId}`;
  const {session}=await issueSession(db,security(env.AUTH_MASTER_KEY),base.ownerId,'ADMIN');
  const media=createMediaService(db,env);
  try{
    for(const p of defs.products){await guard();const row=await changeCatalog(db,session,'product','CREATED',p.id,schemas('product').create.parse({id:p.id,slug:p.slug,name:p.name,description:'Синтетическая товарная карточка QA',manufacturer:'QA',categoryId:base.category[p.category],collectionIds:p.collections.map(c=>base.collection[c])}),requestId);await changeCatalog(db,session,'product','PUBLISHED',p.id,{version:row.version},requestId);}
    for(const item of defs.items){
      await guard();
      const op=action=>fixtureId(runId,`${item.alias}:${action}`);
      const {id,sku,productId,condition,metal,color,fineness,weightGrams,sizeValue,sizeUnit,stones,defects}=item;
      let row=await changeItem(db,session,'create',id,createItem.parse({id,sku,productId,branchId:base.branchIds[item.branch],condition,metal,color,fineness,weightGrams,sizeValue,sizeUnit,stones,defects,uin:null,manufacturerSku:null,conditionDescription:condition==='USED'?'Тестовое бывшее в употреблении изделие':null,completeness:'Тестовая упаковка',operationId:op('create')}),requestId,media.storage);
      row=await changeItem(db,session,'price',id,priceItem.parse({version:row.version,priceKopecks:item.oldPriceKopecks,reason:'QA первоначальная цена',operationId:op('price-old')}),requestId,media.storage);
      row=await changeItem(db,session,'price',id,priceItem.parse({version:row.version,priceKopecks:item.priceKopecks,reason:'QA актуальная цена',operationId:op('price')}),requestId,media.storage);
      await attachFixtureMedia(db,media,session,base.ownerEmployeeId,runId,item,row,guard);
      await guard();
      const updated=await db.item.findUniqueOrThrow({where:{id},select:{version:true}});
      await changeItem(db,session,'receive',id,itemRevision.parse({version:updated.version,operationId:op('receive')}),requestId,media.storage);
      console.log(`QA: подготовлен ${item.alias}`);
    }
  }finally{await db.session.updateMany({where:{id:session.id,revokedAt:null},data:{revokedAt:new Date()}});}
}
