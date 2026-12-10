import { ownerTransaction } from './admin-staff.service.js';
import { reject } from './auth.service.js';
import { publicStock, publicImagePath } from './catalog.service.js';

import { conflict, slugify, nextStatus, same, assertDirectoryDeletable, assertProductDeletable } from './admin-catalog-policy.js';
export { CatalogConflict } from './admin-catalog-policy.js';
const mediaSelect = { orderBy:[{position:'asc'},{id:'asc'}], select:{caption:true,altText:true, asset:{select:{id:true,objectKey:true,access:true,mimeType:true,storageKind:true,state:true}}} };
const mediaDto = (rows,kind,id) => rows.flatMap(({caption,altText,asset}) => { const url=asset.storageKind==='UPLOAD'&&asset.state==='READY'?`/api/admin/${kind}/${id}/media/preview/${asset.id}/thumb.webp`:publicImagePath(asset); return url ? [{caption:altText??caption,url}] : []; });
const productInclude = { category:true, collections:{include:{collection:true}}, _count:{select:{items:true,favorites:true}},
  items:{where:publicStock,select:{id:true},take:1}, media:mediaSelect };
function dto(kind,row) {
  if (kind !== 'product') return row;
  const {items,media,collections,...rest}=row;
  return {...rest, collectionIds:collections.map(x=>x.collectionId).sort(), collections:collections.map(x=>x.collection),
    available:items.length>0, visible:row.status==='PUBLISHED' && row.category.status==='PUBLISHED' && items.length>0, photos:mediaDto(media,'products',row.id)};
}
const include = kind => kind==='product' ? productInclude : {_count:{select:{products:true}}};
async function read(tx,kind,id) {
  const row=await tx[kind].findUnique({where:{id},include:include(kind)});
  if (!row) reject(404);
  return dto(kind,row);
}
export const catalogDetail = read;
export async function catalogList(db,kind,{q,status,page,limit,categoryId,collectionId,stock}) {
  const where={...(status&&{status}), ...(q&&{OR:[{name:{contains:q,mode:'insensitive'}},{slug:{contains:q,mode:'insensitive'}},...(kind==='product'?[{items:{some:{sku:{contains:q,mode:'insensitive'}}}}]:[])]}),
    ...(kind==='product'&&{...(categoryId&&{categoryId}),...(collectionId&&{collections:{some:{collectionId}}}), ...(stock&&{items:stock==='available'?{some:publicStock}:{none:publicStock}})})};
  const [total,rows]=await db.$transaction([db[kind].count({where}),db[kind].findMany({where,include:include(kind),skip:(page-1)*limit,take:limit,orderBy:[...(kind==='product'?[]:[{sortOrder:'asc'}]),{name:'asc'},{id:'asc'}]})],{isolationLevel:'RepeatableRead'});
  return {total,page,limit,rows:rows.map(r=>dto(kind,r))};
}
export async function catalogItems(db,id,{page,limit}) {
  await read(db,'product',id);
  const where={productId:id};
  const [total,rows]=await db.$transaction([db.item.count({where}),db.item.findMany({where,skip:(page-1)*limit,take:limit,orderBy:{sku:'asc'},select:{id:true,sku:true,status:true,condition:true,priceKopecks:true,weightGrams:true,sizeValue:true,sizeUnit:true,branch:{select:{name:true,address:true,active:true}},media:mediaSelect}})],{isolationLevel:'RepeatableRead'});
  return {total,page,limit,rows:rows.map(({media,priceKopecks,...r})=>({...r,priceKopecks:priceKopecks?.toString()??null,photos:mediaDto(media,'items',r.id)}))};
}
function snapshot(kind,row) {
  const keys=['name','description',...(kind==='product'?['manufacturer','categoryId','collectionIds']:['sortOrder'])];
  return Object.fromEntries(keys.map(k=>[k,row[k]]));
}
async function validateLinks(tx,data,before) {
  const category=await tx.category.findUnique({where:{id:data.categoryId}});
  if (!category || (category.status==='ARCHIVED' && before?.categoryId!==category.id)) conflict('Выберите действующую категорию.');
  if (before?.status==='PUBLISHED' && category.status!=='PUBLISHED') conflict('Для опубликованного изделия нужна опубликованная категория.');
  const groups=await tx.collection.findMany({where:{id:{in:data.collectionIds}}});
  if (groups.length!==data.collectionIds.length || groups.some(g=>g.status==='ARCHIVED'&&!before?.collectionIds.includes(g.id))) conflict('Одна из коллекций недоступна.');
}
export function changeCatalog(db,session,kind,action,id,input,requestId) {
  return ownerTransaction(db,session,null,null,async(tx,actor)=>{
    const model=tx[kind], objectType=kind[0].toUpperCase()+kind.slice(1);
    const log=(objectId,changes)=>tx.auditEvent.create({data:{actorId:actor.id,objectType,objectId,action:kind.toUpperCase()+'_'+action,requestId:String(requestId??''),changes}});
    if (action==='CREATED') {
      const {id:recordId,slug:explicit,...fields}=input;
      if (kind==='product') fields.collectionIds.sort();
      const signature={...fields,slug:explicit??null};
      const prior=await model.findUnique({where:{id:recordId}});
      if (prior) {
        const event=await tx.auditEvent.findFirst({where:{objectType,objectId:recordId,action:kind.toUpperCase()+'_CREATED',actorId:actor.id}});
        if (!event || !same(event.changes?.input,signature)) conflict('Идентификатор создания уже использован.');
        return read(tx,kind,recordId);
      }
      // A delayed retry of an old create request must not resurrect a deleted record.
      if (await tx.auditEvent.findFirst({where:{objectType,objectId:recordId,action:kind.toUpperCase()+'_DELETED'},select:{id:true}})) conflict('Эта запись уже была удалена. Создайте новую карточку.');
      if (kind==='product') await validateLinks(tx,fields);
      const base=explicit??slugify(fields.name); let slug=base;
      for(let n=2;await model.findUnique({where:{slug}});n++) { const suffix='-'+n; slug=base.slice(0,120-suffix.length).replace(/-+$/,'')+suffix; }
      if (explicit && slug!==explicit) conflict('Адрес уже занят. Свободный вариант: '+slug+'.');
      const {collectionIds,...data}=fields;
      await model.create({data:{...data,id:recordId,slug,...(kind==='product'&&{collections:{create:collectionIds.map(collectionId=>({collectionId}))}})}});
      await log(recordId,{input:signature,slug}); return read(tx,kind,recordId);
    }
    // Lock the parent before counting references, including writers outside ownerTransaction.
    if (kind==='product' && action==='DELETED') await tx.$queryRaw`SELECT id FROM "Product" WHERE id=${id}::uuid FOR UPDATE`;
    const before=await read(tx,kind,id);
    if (before.version!==input.version) conflict('Карточка изменена в другой вкладке. Загрузите актуальную версию.');
    if (action==='DELETED') {
      if(kind==='product') {
        assertProductDeletable(before);
        const media=await tx.productMedia.findMany({where:{productId:id},select:{assetId:true}});
        const assetIds=media.map(m=>m.assetId);
        await tx.productMedia.deleteMany({where:{productId:id}});
        await tx.productCollection.deleteMany({where:{productId:id}});
        // Static assets and assets still referenced by any other entity are never removed.
        const queued=await tx.asset.updateMany({where:{storageKind:'UPLOAD',OR:[{id:{in:assetIds},state:'READY'},{uploadScope:'product:'+id,state:'STAGED'}],orderMedia:{none:{}},fittingMedia:{none:{}},saleMedia:{none:{}},orderDocuments:{none:{}},saleDocuments:{none:{}},productMediaLinks:{none:{}},itemMediaLinks:{none:{}},branchMediaLinks:{none:{}},itemDocumentLinks:{none:{}}},data:{state:'DELETING',access:'PRIVATE',expiresAt:new Date()}});
        const result=await model.deleteMany({where:{id,version:input.version}});
        if(result.count!==1) conflict('Карточка изменена. Обновите данные.');
        await log(id,{before:{...snapshot(kind,before),slug:before.slug,status:before.status,version:before.version},assetIds,queuedAssets:queued.count});
        return {id,deleted:true};
      }
      assertDirectoryDeletable(kind,before);
      // Restrictive foreign keys also prevent deletion if a new link appears concurrently.
      const result=await model.deleteMany({where:{id,version:input.version,isSystem:false}});
      if(result.count!==1) conflict('Карточка изменена. Обновите данные.');
      await log(id,{before:{...snapshot(kind,before),slug:before.slug,status:before.status,version:before.version}});
      return {id,deleted:true};
    }
    let data,changes;
    if(action==='UPDATED') {
      if(before.status==='ARCHIVED') conflict('Сначала восстановите карточку из архива.');
      const {version,...fields}=input;
      if(kind==='product') fields.collectionIds.sort();
      if(before.isSystem && fields.name!==before.name) conflict('Название системной записи защищено.');
      const old=snapshot(kind,before);
      if(same(old,fields)) return before;
      if(kind==='product') await validateLinks(tx,fields,before);
      const {collectionIds,...base}=fields;
      if(kind==='product'&&!same(old.collectionIds,collectionIds)) {
        await tx.productCollection.deleteMany({where:{productId:id,collectionId:{notIn:collectionIds}}});
        await tx.productCollection.createMany({data:collectionIds.map(collectionId=>({productId:id,collectionId})),skipDuplicates:true});
      }
      data=base; changes={before:old,after:fields};
    } else {
      if(before.isSystem) conflict('Статус системной записи защищён.');
      const commands={PUBLISHED:'publish',UNPUBLISHED:'unpublish',ARCHIVED:'archive',RESTORED:'restore'};
      const status=nextStatus(before.status,commands[action]);
      if(kind==='product'&&status==='ARCHIVED'&&await tx.fittingRequest.count({where:{item:{productId:id},status:{notIn:['COMPLETED','CANCELLED']}}}))conflict('Карточка участвует в действующей примерке.');
      if(kind==='product'&&status==='ARCHIVED'&&await tx.orderItem.count({where:{productId:id,order:{status:{notIn:['COMPLETED','CANCELLED']}}}}))conflict('Карточка участвует в действующем заказе.');
      if(kind==='product'&&status==='PUBLISHED'&&before.category.status!=='PUBLISHED') conflict('Сначала опубликуйте категорию.');
      if(kind==='category'&&status!=='PUBLISHED'&&await tx.product.count({where:{categoryId:id,status:'PUBLISHED'}})) conflict('Сначала перенесите или снимите с публикации связанные изделия.');
      data={status}; changes={status:{before:before.status,after:status}};
    }
    const result=await model.updateMany({where:{id,version:input.version},data:{...data,version:{increment:1}}});
    if(result.count!==1) conflict('Карточка изменена. Обновите данные.');
    await log(id,changes); return read(tx,kind,id);
  });
}
