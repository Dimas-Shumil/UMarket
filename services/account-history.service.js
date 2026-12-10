import { publicImagePath } from './catalog.service.js';
// Only immutable historical consumer data, never employee or internal metadata.
export function consumerSnapshot(s={}){
 const keys=['name','description','manufacturer','sku','manufacturerSku','metal','color','fineness','weightGrams','sizeValue','sizeUnit','condition','conditionDescription','defects','completeness','category','categorySlug','priceKopecks'];
 return {...Object.fromEntries(keys.filter(k=>s[k]!=null).map(k=>[k,s[k]])),stones:Array.isArray(s.stones)?s.stones.map(x=>Object.fromEntries(['kind','quantity','carats','cut','color','clarity'].filter(k=>x[k]!=null).map(k=>[k,x[k]]))):[]};
}
const media={where:{kind:'photo',asset:{state:'READY',access:'PUBLIC'}},include:{asset:true},orderBy:[{position:'asc'},{id:'asc'}]};
export const documentRefs=docs=>[...new Map(docs.filter(x=>x.asset.state==='READY'&&x.asset.access==='PUBLIC'&&publicImagePath(x.asset)).map(x=>[x.assetId,x])).values()].map(x=>({assetId:x.assetId,checksum:x.asset.checksum,kind:x.kind,caption:x.caption,position:x.position}));
export async function saleHistory(tx,itemId){
 const item=await tx.item.findUniqueOrThrow({where:{id:itemId},include:{media,product:{include:{media,category:true}},documents:{where:{asset:{state:'READY',access:'PUBLIC'}},include:{asset:true},orderBy:[{position:'asc'},{id:'asc'}]}}});
 const links=[...new Map([...item.media,...(item.condition==='NEW'?item.product.media:[])].filter(x=>publicImagePath(x.asset)).map(x=>[x.assetId,x])).values()];
 return {categorySlug:item.product.category.slug,category:item.product.category.name,salePhotoRefs:links.map((x,position)=>({assetId:x.assetId,checksum:x.asset.checksum,position,source:'SALE'})),saleDocumentRefs:documentRefs(item.documents)};
}
export async function freezeSaleHistory(tx,sale,history){
 if(history.salePhotoRefs.length)await tx.offlineSaleMedia.createMany({data:history.salePhotoRefs.map(x=>({saleId:sale.id,...x}))});
 await freezeDocuments(tx,'offlineSaleDocument','saleId',sale.id,history.saleDocumentRefs);
}
export async function freezeDocuments(tx,model,key,id,refs){
 if(refs.length)await tx[model].createMany({data:refs.map(x=>({[key]:id,...x}))});
}
