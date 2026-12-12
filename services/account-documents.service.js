import {orderOwnerWhere,collectionScope} from './account-policy.js';

export const validLink=x=>x.asset?.state==='READY'&&x.asset.checksum===x.checksum;
export const docDto=x=>({id:x.id,kind:x.kind,caption:x.caption,url:`/api/account/documents/${x.id}/download`});
const fields={id:true,assetId:true,checksum:true,kind:true,caption:true,asset:{select:{state:true,checksum:true}}};
const key=(lineId,assetId)=>JSON.stringify([lineId,assetId]);

// Only merge the two historical layers of the very same order line and asset.
// A shared certificate on different order lines, or an unrelated offline sale,
// is not a duplicate. Invalid sale links must never suppress valid order links.
export function documentPage(orderLinks,saleLinks,q){
 const sales=saleLinks.filter(validLink);
 const superseded=new Set();
 for(const row of sales){
  const lineId=row.sale?.reservation?.orderItem?.id;
  if(lineId)superseded.add(key(lineId,row.assetId));
 }
 const rows=[...orderLinks.filter(x=>validLink(x)&&!superseded.has(key(x.orderItemId,x.assetId))),...sales];
 const offset=(q.page-1)*q.limit;
 return {total:rows.length,page:q.page,limit:q.limit,rows:rows.slice(offset,offset+q.limit).map(docDto)};
}

export async function listDocuments(db,customerId,q){
 return db.$transaction(async tx=>{
  // Reuse the same ownership predicates as the protected download endpoint.
  // Read only scoped metadata, never file contents or full purchase snapshots.
  // Deduplicate and validate BEFORE pagination; preserve source/id ordering.
  const [orders,sales]=await Promise.all([
   tx.orderItemDocument.findMany({
    where:{orderItem:{order:{is:orderOwnerWhere(customerId)}},asset:{state:'READY'}},
    select:{...fields,orderItemId:true},orderBy:{id:'asc'}
   }),
   tx.offlineSaleDocument.findMany({
    where:{sale:{is:collectionScope(customerId)},asset:{state:'READY'}},
    select:{...fields,sale:{select:{reservation:{select:{orderItem:{select:{id:true}}}}}}},orderBy:{id:'asc'}
   })
  ]);
  return documentPage(orders,sales,q);
 },{isolationLevel:'RepeatableRead'});
}
