import {tradeTest,expect,uiLogin,staff,http,adminGet,adminPost,randomUUID,readItem,fresh} from '../helpers/trade.mjs';
import {checkout} from '../helpers/orders.mjs';
import {completePickup,reserve} from '../helpers/sales.mjs';
import {visit} from '../helpers/fittings.mjs';
import {section,emptyCollection,accountPage,relogin} from '../helpers/account.mjs';
import {purchase,saleDb,assertForeign,assertHistoryMaterials,materialHashes,historyLinks,replaceModelPhoto,assertDetachedHistoricalAsset} from '../helpers/purchase-history.mjs';
tradeTest('pickup','C01: multiple paid purchases, no premature acquisition',async(f,qa)=>{
 await uiLogin(f.page,qa.buyer);await emptyCollection(f.context);const host=await accountPage(f.page,'collection');await expect(host).toContainText('В этом разделе пока нет записей.');
 const {row}=await checkout(f.page,qa,{guest:false});await emptyCollection(f.context);await completePickup(f,qa,row,{beforeComplete:()=>emptyCollection(f.context)});
 for(const i of qa.items){const {row:p}=await purchase(f,qa,i,'ORDER');expect(p.source.id===row.id).toBe(true);await assertForeign(f,qa,p);}
 await relogin(f.page,qa.buyer);const list=await section(f.context,'collection','?sort=oldest');expect(list.total).toBe(2);expect(new Set(list.rows.map(x=>x.id)).size).toBe(2);await accountPage(f.page,'collection');await expect(f.page.locator('.account-collection article')).toHaveCount(2);
});
tradeTest('fittingpurchase','C02: purchase after free fitting',async(f,qa)=>{const row=await visit(f,qa,true);const {row:p}=await purchase(f,qa,qa.items[0],'FITTING');expect(p.source.id===row.id).toBe(true);expect((await section(f.context,'collection')).total).toBe(1);await assertForeign(f,qa,p);await staff(f.browser,qa,'OWNER',c=>adminPost(c,'/sales/'+p.id+'/claim',{},404));});
tradeTest('reserve','C03: employee reserve does not become an acquisition',async(f,qa)=>{await uiLogin(f.page,qa.buyer);await staff(f.browser,qa,'OWNER',async c=>{const r=await reserve(c,qa,qa.items[0]);expect((await readItem(qa,qa.items[0])).active).toBe(1);await emptyCollection(f.context);await adminPost(c,'/reservations/'+r.id+'/cancel',{operationId:randomUUID()});});await emptyCollection(f.context);});
tradeTest('historymedia','C04: immutable sale snapshot and protected historical material',async(f,qa)=>{
 await uiLogin(f.page,qa.buyer);const i=qa.items[0];const oldPhoto=await staff(f.browser,qa,'OWNER',c=>replaceModelPhoto(c,qa,i,'#83745f'));const {row:order}=await checkout(f.page,qa,{guest:false});await completePickup(f,qa,order);const {row,sale,host}=await purchase(f,qa,{...i,photos:[...i.photos,oldPhoto]},'ORDER');expect(row.documents.length).toBe(1);expect(row.documents[0].kind).toBe('qa-description');await expect(host.getByRole('link',{name:/ТЕСТОВЫЙ ДОКУМЕНТ/})).toBeVisible();const hashes=await assertHistoryMaterials(f.context,row,sale),links=await historyLinks(sale);
 await assertForeign(f,qa,row);await fresh(f.browser,async c=>{for(const p of row.photos)expect((await c.request.get(p.fullUrl)).status()).toBe(401);for(const d of row.documents)expect((await c.request.get(d.url)).status()).toBe(401);});expect((await f.context.request.get(`/api/account/collection/${row.id}/media/${randomUUID()}/full.webp`)).status()).toBe(404);
 await staff(f.browser,qa,'OWNER',async c=>{const replacement=await replaceModelPhoto(c,qa,i,'#4e6656');expect(replacement===oldPhoto).toBe(false);await http(c,'/items/'+i.id+'/price',{admin:true,method:'PATCH',status:409,body:{version:(await readItem(qa,i)).version,operationId:randomUUID(),priceKopecks:i.priceKopecks,reason:'QA попытка изменения проданного экземпляра'}});const p=await adminGet(c,'/products/'+i.productId);await http(c,'/products/'+i.productId,{admin:true,method:'PATCH',body:{version:p.version,name:'QA изменённая карточка',description:'QA новое описание',manufacturer:p.manufacturer,categoryId:p.categoryId,collectionIds:p.collectionIds}});const live=await adminGet(c,'/products/'+i.productId);expect(live.name).toBe('QA изменённая карточка');await adminPost(c,'/products/'+i.productId+'/archive',{version:live.version});});
 await assertDetachedHistoricalAsset(sale,oldPhoto);expect(await saleDb(qa,i)).toEqual(sale);expect(await historyLinks(sale)).toEqual(links);expect(await section(f.context,'collection/'+row.id)).toEqual(row);expect(await materialHashes(f.context,row)).toEqual(hashes);await f.page.reload();await expect(host).toContainText(row.snapshot.name);
 // The global page must expose one valid sale document, not both history links.
 expect(new Set(row.documents.map(d=>d.id)).size).toBe(row.documents.length);
 const docs=await section(f.context,'documents','?page=1&limit=1');
 expect(docs.total).toBe(1);
 expect(docs.rows).toEqual(row.documents);
 const next=await section(f.context,'documents','?page=2&limit=1');
 expect(next.total).toBe(1);expect(next.rows).toEqual([]);
 await accountPage(f.page,'documents');
 const documentLinks=f.page.getByRole('link',{name:/ТЕСТОВЫЙ ДОКУМЕНТ/});
 await expect(documentLinks).toHaveCount(1);await expect(documentLinks.first()).toBeVisible();
});
