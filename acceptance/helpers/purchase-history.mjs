import {createHash} from 'node:crypto';
import {expect,http,publicStock} from './trade.mjs';
import {withDatabase} from './database.mjs';
import {section,detail,otherBuyer} from './account.mjs';
export async function saleDb(qa,item){if(!qa.items.some(i=>i.id===item.id))throw new Error('QA invalid history scope');return withDatabase(async db=>{const {rows:[row]}=await db.query(`SELECT s.id,s."itemId",s."branchId",s."reservationId",s."priceKopecks"::text AS price,s."originalPriceKopecks"::text AS original,s."discountKopecks"::text AS discount,s."soldAt",s.snapshot FROM "OfflineSale" s JOIN "Item" i ON i.id=s."itemId" WHERE i.id=$1 AND i.sku=$2`,[item.id,item.sku]);if(!row)throw new Error('QA missing sale');return row;});}
export async function purchase(f,qa,item,type){const sale=await saleDb(qa,item),list=await section(f.page.context(),'collection'),row=list.rows.find(r=>r.id===sale.id);expect(Boolean(row)).toBe(true);expect(row.source.type).toBe(type);expect(row.snapshot.sku===item.sku).toBe(true);expect(row.priceKopecks).toBe(sale.price);expect(row.priceKopecks).toBe(item.priceKopecks);expect(row.snapshot.name).toBe(sale.snapshot.name);for(const key of ['sku','metal','color','fineness','weightGrams','sizeValue','sizeUnit','condition','conditionDescription','defects','completeness'])if(sale.snapshot[key]!=null)expect(row.snapshot[key]).toEqual(sale.snapshot[key]);expect(sale.discount).toBe('0');expect(sale.original).toBe(item.priceKopecks);expect(row.soldAt).toBe(sale.soldAt.toISOString());expect(row.photos.map(p=>p.assetId).sort()).toEqual([...item.photos].sort());await publicStock(f.page.context(),item,false);const host=await detail(f.page,'collection',row);await expect(host).toContainText(item.sku);return {row,sale,host};}
export async function assertForeign(f,qa,row){await otherBuyer(f.browser,qa,async c=>{await http(c,'/account/collection/'+row.id,{status:404});for(const x of row.photos)for(const url of [x.url,x.fullUrl])expect((await c.request.get(url)).status()).toBe(404);for(const d of row.documents)expect((await c.request.get(d.url)).status()).toBe(404);});}
async function binary(c,url,download=false){const r=await c.request.get(url,{maxRedirects:0});expect(r.status()).toBe(200);expect(r.headers()['cache-control']).toBe('private, no-store');expect(r.headers()['content-type']).toContain('image/webp');if(download)expect(r.headers()['content-disposition']).toContain('attachment');const data=await r.body();expect(data.length).toBeGreaterThan(0);return createHash('sha256').update(data).digest('hex');}
export async function materialHashes(c,row){const result={};for(const p of row.photos){result[p.url]=await binary(c,p.url);result[p.fullUrl]=await binary(c,p.fullUrl);}for(const d of row.documents)result[d.url]=await binary(c,d.url,true);return result;}
export async function historyLinks(sale){return withDatabase(async db=>{const {rows:photos}=await db.query(`SELECT h."assetId",h.checksum,a.checksum AS actual,a.variants FROM "OfflineSaleMedia" h JOIN "Asset" a ON a.id=h."assetId" WHERE h."saleId"=$1 ORDER BY h.position,h.id`,[sale.id]);const {rows:documents}=await db.query(`SELECT h.id,h."assetId",h.checksum,a.checksum AS actual FROM "OfflineSaleDocument" h JOIN "Asset" a ON a.id=h."assetId" WHERE h."saleId"=$1 ORDER BY h.position,h.id`,[sale.id]);return {photos,documents};});}
export async function assertHistoryMaterials(c,row,sale){const links=await historyLinks(sale),hashes=await materialHashes(c,row);expect(links.photos.length).toBe(row.photos.length);expect(links.documents.length).toBe(row.documents.length);for(const p of links.photos){expect(p.checksum).toBe(p.actual);const m=row.photos.find(x=>x.assetId===p.assetId);expect(hashes[m.fullUrl]).toBe(p.checksum);expect(hashes[m.url]).toBe(p.variants.thumb.checksum);}for(const d of links.documents){expect(d.checksum).toBe(d.actual);const link=row.documents.find(x=>x.id===d.id);expect(Boolean(link)).toBe(true);expect(hashes[link.url]).toBe(d.checksum);}return hashes;}

// Model gallery is editable even when a physical item has been sold. Only this
// scenario's own product is changed via the documented admin upload/gallery API.
export async function replaceModelPhoto(c,qa,item,color){
 if(!qa.items.some(i=>i.id===item.id)||!['#83745f','#4e6656'].includes(color))throw new Error('QA invalid model media scope');
 const {default:sharp}=await import('sharp');
 const {randomUUID}=await import('node:crypto');
 const bytes=await sharp({create:{width:800,height:800,channels:3,background:color}}).png().toBuffer();
 const {csrf}=await http(c,'/auth/context',{admin:true});
 const path='/products/'+item.productId+'/media';
 const result=await c.request.post('/api/admin'+path+'/uploads',{headers:{origin:'http://127.0.0.1:3001','x-csrf-token':csrf,'x-upload-id':randomUUID()},multipart:{photo:{name:'qa-test-photo.png',mimeType:'image/png',buffer:bytes}},maxRedirects:0,timeout:30000});
 expect(result.status()).toBe(201);const {assetId}=await result.json();
 const gallery=await http(c,path,{admin:true});const next=await http(c,path,{admin:true,method:'PUT',body:{version:gallery.version,operationId:randomUUID(),media:[{assetId,altText:'QA синтетическое изображение модели'}]}});
 expect(next.media.map(x=>x.assetId)).toEqual([assetId]);return assetId;
}
export async function assertDetachedHistoricalAsset(sale,assetId){
 const {rows:[r]}=await withDatabase(db=>db.query(`SELECT a.state,a.checksum,(SELECT count(*)::int FROM "ProductMedia" p WHERE p."assetId"=a.id) AS models,(SELECT count(*)::int FROM "ItemMedia" i WHERE i."assetId"=a.id) AS items,(SELECT count(*)::int FROM "OfflineSaleMedia" h WHERE h."saleId"=$1 AND h."assetId"=a.id AND h.checksum=a.checksum) AS history FROM "Asset" a WHERE a.id=$2`,[sale.id,assetId]));
 expect(Boolean(r)).toBe(true);expect(r.state).toBe('READY');expect(r.models).toBe(0);expect(r.items).toBe(0);expect(r.history).toBe(1);
}
