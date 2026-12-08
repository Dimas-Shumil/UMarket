import { mediaEditor } from './admin-media.js';
import { request, context, goLogin, roleNames } from './admin.js';
const $=id=>document.getElementById(id), el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
const pageType=document.body.dataset.catalogPage, product=pageType.startsWith('product'), endpoint='/'+(product?'products':pageType), isEditor=pageType==='product-edit';
const form=$('record'), fields=form.elements, labels={DRAFT:'Черновик',PUBLISHED:'Опубликовано',ARCHIVED:'Архив'}, statusLabels={AT_BRANCH:'В филиале',DRAFT:'Черновик',SOLD:'Продано',IN_TRANSIT:'В пути',WRITTEN_OFF:'Списано',INSPECTION:'На проверке'};
let row=null, draftId=null, baseline='', busy=false, page=1, total=0, itemsPage=1, categories=[], collections=[], latest=null, listRevision=0, itemRevision=0, editorRevision=0;
const notice=msg=>{$('notice').textContent=msg;}, feedback=msg=>{$('feedback').textContent=msg;};
function fail(e){if(e.status===401){goLogin();return;} notice(e.message||'Ошибка запроса.');}
function mainDirty(){return !$('editor').hidden&&JSON.stringify(payload())!==baseline;}
function dirty(){return mainDirty()||!!media?.dirty();}
const media=mediaEditor({getRecord:()=>row,mainDirty,lock,onSaved:async()=>{const current=await request(endpoint+'/'+row.id);display(current);showTab('media');await media.load();}});
function allowLeave(){return !busy&&!media?.busy()&&(!dirty()||confirm('Отменить несохранённые изменения?'));}
window.addEventListener('beforeunload',event=>{if(dirty()||busy||media?.busy()){event.preventDefault();event.returnValue='';}});
function payload(){
 const common={name:fields.name.value.trim(),description:fields.description.value.trim()||null};
 if(product){common.manufacturer=fields.manufacturer.value.trim()||null;common.categoryId=fields.categoryId.value;common.collectionIds=[...$('groups').querySelectorAll('input:checked')].map(i=>i.value).sort();}
 else common.sortOrder=Number(fields.sortOrder.value);
 if(!row){common.id=draftId;if(fields.slug.value.trim())common.slug=fields.slug.value.trim();}else common.version=row.version;
 return common;
}
function options(select,rows,empty,selected){select.replaceChildren(new Option(empty,''));for(const r of rows){const o=new Option(r.name+(r.status!=='PUBLISHED'?' · '+labels[r.status]:''),r.id);select.append(o);}select.value=selected||'';}
async function directory(path){let list=[],p=1;for(;;){const result=await request(path+'?limit=100&page='+p++);list.push(...result.rows);if(list.length>=result.total||!result.rows.length)return list;}}
async function loadDirectories(){if(!product)return;[categories,collections]=await Promise.all([directory('/categories'),directory('/collections')]);options($('filters').elements.categoryId,categories,'Все категории');options($('filters').elements.collectionId,collections,'Все коллекции');}
function showTab(name){for(const node of document.querySelectorAll('[data-panel]'))node.hidden=node.dataset.panel!==name;for(const button of document.querySelectorAll('[data-tab]'))button.setAttribute('aria-pressed',String(button.dataset.tab===name));}
function photos(host,rows){host.replaceChildren();if(!rows.length)host.append(el('p','Нет доступных фотографий','muted'));for(const p of rows){const img=el('img');img.src=p.url;img.alt=p.caption||'Фото изделия';img.loading='lazy';host.append(img);}}
async function showItems(reset=true){if(!row)return;const id=row.id, revision=++itemRevision; $('more-items').disabled=true;if(reset){itemsPage=1;$('items').replaceChildren();}const result=await request(endpoint+'/'+id+'/items?page='+itemsPage);if(row?.id!==id||revision!==itemRevision)return;
 for(const r of result.rows){const box=el('div',null,'catalog-item');box.append(el('strong',r.sku+' · '+(statusLabels[r.status]||r.status)),el('p',(r.condition==='USED'?'Бывшее в употреблении':'Новое')+' · '+(r.branch?.address||'Без филиала')+(r.branch&&!r.branch.active?' (отключён)':'')),el('p','Цена: '+(r.priceKopecks==null?'не указана':(BigInt(r.priceKopecks)/100n).toString()+','+(BigInt(r.priceKopecks)%100n).toString().padStart(2,'0')+' ₽')+' · Вес: '+(r.weightGrams??'—')+' · Размер: '+(r.sizeValue??'—')+' '+(r.sizeUnit??'')));const gallery=el('div',null,'catalog-photos');photos(gallery,r.photos);box.append(gallery);$('items').append(box);}
 if(reset&&!result.rows.length)$('items').append(el('p','Нет экземпляров','muted'));$('more-items').hidden=itemsPage*result.limit>=result.total;itemsPage++;$('more-items').disabled=false;
}
function display(r){++itemRevision;++editorRevision;row=r;draftId=r?.id||crypto.randomUUID();latest=null;$('editor').hidden=false;$('catalog-list').hidden=true;$('create').hidden=true;form.reset();feedback('');$('compare').hidden=$('comparison').hidden=true;
 $('editor-title').textContent=r?'Редактирование':'Новая карточка';$('record-status').textContent=r?labels[r.status]+(r.isSystem?' · Системная':product&&r.status==='PUBLISHED'?(r.visible?' · Видна на сайте':' · Ожидает наличия'):'')+' · Версия '+r.version:'Черновик';
 fields.name.value=r?.name||'';fields.name.readOnly=!!r?.isSystem;fields.slug.value=r?.slug||'';fields.slug.readOnly=!!r;fields.description.value=r?.description||'';fields.sortOrder.value=r?.sortOrder??0;
 $('sort-field').hidden=product;$('product-fields').hidden=$('tabs').hidden=!product;
 if(product){fields.manufacturer.value=r?.manufacturer||'';options(fields.categoryId,categories.filter(c=>c.status!=='ARCHIVED'||c.id===r?.categoryId),'Выберите категорию',r?.categoryId);$('groups').replaceChildren();for(const c of collections.filter(c=>c.status!=='ARCHIVED'||r?.collectionIds.includes(c.id))){const label=el('label');const input=el('input');input.type='checkbox';input.value=c.id;input.checked=r?.collectionIds.includes(c.id)||false;label.append(input,document.createTextNode(c.name+(c.status==='PUBLISHED'?'':' · '+labels[c.status])));$('groups').append(label);}if(media)media.reset(r);else photos($('photos'),r?.photos||[]);$('items').replaceChildren(el('p',r?'Откройте вкладку для просмотра экземпляров.':'Сначала сохраните карточку.','muted'));$('more-items').hidden=true;}
 showTab('main');$('record-fields').disabled=r?.status==='ARCHIVED';$('save').hidden=r?.status==='ARCHIVED';$('commands').replaceChildren();
 if(r&&!r.isSystem){const commands={DRAFT:[['publish','Опубликовать'],['archive','Архивировать']],PUBLISHED:[['unpublish','Снять с публикации'],['archive','Архивировать']],ARCHIVED:[['restore','Восстановить в черновики']]};for(const [action,title] of commands[r.status]){const b=el('button',title,'subtle');b.type='button';b.addEventListener('click',()=>command(action,title));$('commands').append(b);}{const b=el('button',product?'Удалить изделие':'Удалить','danger-button');b.type='button';b.addEventListener('click',removeRecord);$('commands').append(b);}}
 baseline=JSON.stringify(payload());notice('');
}
function lock(value){busy=value;for(const b of document.querySelectorAll('#editor button'))b.disabled=value;$('record-fields').disabled=value||row?.status==='ARCHIVED';}
async function save(){if(busy||media?.busy())return;if(media?.dirty()){feedback('Сначала сохраните или отмените изменения фотографий.');return;}if(!form.reportValidity())return;if(product&&!fields.categoryId.value){showTab('main');feedback('Выберите категорию.');return;}const body=payload();lock(true);feedback('');try{const result=await request(endpoint+(row?'/'+row.id:''),row?'PATCH':'POST',body);display(result);if(isEditor&&location.pathname.endsWith('/new'))history.replaceState(null,'','/admin/products/'+result.id+'/edit');feedback('Сохранено.');}catch(e){if(e.status===401)return goLogin();feedback(e.message);$('compare').hidden=!(row&&e.status===409);if(!row&&e.status!==409)feedback(e.message+' Повторное сохранение использует тот же идентификатор.');}finally{lock(false);}}
async function command(action,title){if(busy||media?.busy()||!row)return;if(dirty()){feedback('Сначала сохраните или отмените изменения.');return;}if(!confirm(title+'?'))return;lock(true);try{display(await request(endpoint+'/'+row.id+'/'+action,'POST',{version:row.version}));feedback('Статус обновлён.');}catch(e){feedback(e.message);$('compare').hidden=e.status!==409;if(e.status===401)goLogin();}finally{lock(false);}}
async function removeRecord(){
 if(busy||media?.busy()||!row||row.isSystem)return;
 if(dirty()){feedback('Сначала сохраните или отмените изменения.');return;}
 if(product&&row._count.items>0){feedback('У изделия есть физические экземпляры. Используйте архивирование.');return;}
 if(product&&row._count.favorites>0){feedback('Изделие есть в избранном покупателей. Используйте архивирование.');return;}
 if(!product&&row._count.products>0){feedback(pageType==='categories'?'Перенесите все связанные изделия в другую категорию.':'Сначала исключите все связанные изделия из коллекции.');return;}
 if(!confirm('Удалить «'+row.name+'» навсегда? Восстановить запись будет невозможно.'+(product?' Неиспользуемые загруженные фотографии будут поставлены в очередь на очистку.':'')))return;
 lock(true);feedback('');try{
  await request(endpoint+'/'+row.id,'DELETE',{version:row.version});
  if(isEditor){baseline=JSON.stringify(payload());lock(false);location.replace('/admin/products');return;}
  ++editorRevision;row=null;baseline='';$('editor').hidden=true;$('catalog-list').hidden=$('create').hidden=false;
  await list();
 }catch(e){feedback(e.status===404?'Запись уже отсутствует. Вернитесь к списку.':e.message);$('compare').hidden=e.status!==409;if(e.status===401)goLogin();}finally{lock(false);}
}
async function list(){const revision=++listRevision;try{const params=new URLSearchParams({page:String(page)});for(const [k,v] of new FormData($('filters')))if(v)params.set(k,v);const result=await request(endpoint+'?'+params);if(revision!==listRevision)return;total=result.total;if(page>1&&!result.rows.length){page=Math.max(1,Math.ceil(total/result.limit));return list();}$('rows').replaceChildren();for(const r of result.rows){const button=el('button',null,'branch-button staff-row');button.type='button';button.append(el('strong',r.name),el('span',r.slug+' · '+labels[r.status]+(r.isSystem?' · Системная':'')),el('span',product?r.category.name+' · Экземпляров: '+r._count.items+' · '+(r.visible?'На сайте':r.available?'Скрыта':'Нет наличия'):'Связанных карточек: '+r._count.products));button.addEventListener('click',async()=>{if(product){location.href='/admin/products/'+r.id+'/edit';return;}try{const revision=++editorRevision; const data=await request(endpoint+'/'+r.id);if(revision===editorRevision)display(data);}catch(e){fail(e);}});$('rows').append(button);}if(!result.rows.length)$('rows').append(el('p','Нет записей','muted'));$('page').textContent='Страница '+page+' · Всего '+total;$('prev').disabled=page===1;$('next').disabled=page*result.limit>=total;notice('');}catch(e){fail(e);}}
$('filters').addEventListener('submit',e=>{e.preventDefault();page=1;void list();});$('filters').addEventListener('reset',()=>{setTimeout(()=>{page=1;void list();},0);});$('prev').onclick=()=>{page--;void list();};$('next').onclick=()=>{page++;void list();};
$('create').onclick=()=>product?location.assign('/admin/products/new'):display(null);
$('cancel').onclick=()=>{if(!allowLeave())return;baseline=JSON.stringify(payload());if(isEditor)location.href='/admin/products';else{$('editor').hidden=true;$('catalog-list').hidden=$('create').hidden=false;void list();}};
form.addEventListener('submit',e=>{e.preventDefault();void save();});
// Name/slug and category validation must remain accessible even when another tab is selected.
form.addEventListener('invalid',()=>showTab('main'),true);
for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>{showTab(b.dataset.tab);if(b.dataset.tab==='media')void media?.load();if(b.dataset.tab==='items'&&row)void showItems().catch(e=>{feedback(e.message);$('more-items').disabled=false;});};$('more-items').onclick=()=>void showItems(false).catch(e=>{feedback(e.message);$('more-items').disabled=false;});
$('compare').onclick=async()=>{try{latest=await request(endpoint+'/'+row.id);$('current').textContent=JSON.stringify({версия:latest.version,название:latest.name,описание:latest.description,статус:labels[latest.status],...(product?{производитель:latest.manufacturer,категория:latest.category.name,коллекции:latest.collections.map(x=>x.name)}:{порядок:latest.sortOrder})},null,2);$('comparison').hidden=false;}catch(e){feedback(e.message);}};
$('reload').onclick=async()=>{if(busy||media?.busy())return;if(media?.dirty()){feedback('Сначала отмените несохранённые изменения фотографий.');return;}if(!confirm('Заменить несохранённые данные актуальной версией?'))return;try{if(product)await loadDirectories();display(await request(endpoint+'/'+row.id));}catch(e){feedback(e.message);}};
$('logout').onclick=async()=>{if(!allowLeave())return;try{await request('/auth/logout','POST');baseline=JSON.stringify(payload());goLogin();}catch(e){fail(e);}};
async function init(){try{if(!(await context()).authenticated)return goLogin();const me=await request('/me');if(me.role!=='OWNER')return goLogin();$('identity').textContent=me.email+' · '+roleNames[me.role];$('logout').disabled=false;await loadDirectories();if(isEditor){const id=location.pathname.split('/')[3];display(id==='new'?null:await request(endpoint+'/'+id));}else{$('catalog-list').hidden=$('create').hidden=false;$('product-filters').hidden=!product;await list();}}catch(e){fail(e);}}
void init();
