import {categories,collections,routeCollections,selectProducts,money,catalogTabKey,catalogTabDestination} from './catalog-model.js';
const $=s=>document.querySelector(s),create=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const form=$('#catalog-filters'),grid=$('[data-products]'),status=$('[data-catalog-status]'),desktopHost=$('[data-filter-host]'),mobileHost=$('[data-mobile-filter-host]'),dialog=$('#catalog-filter-dialog');
const mobile=matchMedia('(max-width: 900px)');
let products=[],branches=[],ready=false,loaded=false,loadFailed=false;
const tabs=$('.shop-collections');
function syncTabs(){
  const activeKey=catalogTabKey(location.pathname,new URLSearchParams(location.search));
  for(const link of tabs.querySelectorAll('a[href]')){
    const target=new URL(link.href,location.href);
    if(catalogTabKey(target.pathname,target.searchParams)===activeKey) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}
// Handle this navigation before main.js's document-level page transition.
tabs.addEventListener('click',event=>{
  const link=event.target.closest('a[href]');
  if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||link.target||link.hasAttribute('download')||loadFailed)return;
  const target=new URL(link.href,location.href);
  if(target.origin!==location.origin)return;
  event.preventDefault();
  const destination=catalogTabDestination(location,target);
  if(destination===location.pathname+location.search)return;
  history.replaceState({...history.state,catalogScroll:window.scrollY},'',location.href);
  history.pushState({catalogScroll:window.scrollY},'',destination);
  syncTabs();
  render(true);
});
syncTabs();
const labels={sort:'Сортировка',category:'Тип изделия',metal:'Металл',color:'Цвет металла',fineness:'Проба',stones:'Вставка',size:'Размер',condition:'Состояние',branch:'Наличие',min:'Цена от',max:'Цена до',weightMin:'Вес от',weightMax:'Вес до',q:'Поиск'};
const filterConfig=[
  {name:'sort', label:'Сортировка', type:'select', options:[['','По умолчанию'],['price-asc','По цене: сначала ниже'],['price-desc','По цене: сначала выше'],['name','По названию'],['new','Сначала новинки']]},
  {name:'category', label:'Тип изделия', type:'select', options:[['','Все типы'],...Object.entries(categories).map(([v,t])=>[v,t])]},
  {name:'metal', label:'Металл', type:'select', options:[['','Любой металл'],['Золото','Золото'],['Серебро','Серебро'],['Платина','Платина']]},
  {name:'stones', label:'Вставка', type:'select', options:[['','Любые вставки'],['Бриллианты','Бриллианты'],['Цветные камни','Цветные камни'],['Жемчуг','Жемчуг'],['Без вставок','Без вставок'],['Перламутр','Перламутр']]},
  {name:'size', label:'Размер', type:'select', options:[['','Любой размер'],['16','16'],['16.5','16,5'],['17','17'],['18','18'],['45','45 см'],['50','50 см']]},
  {name:'condition', label:'Состояние', type:'select', options:[['','Любое состояние'],['new','Новое'],['used','Бывшее в употреблении']]},
  {name:'branch', label:'Наличие', type:'select', options:[['','Во всех филиалах']]},
  {name:'price', label:'Цена', type:'range', fields:[['min','От'],['max','До']]},
  {name:'weight', label:'Вес', type:'range', fields:[['weightMin','От'],['weightMax','До']]},
];
function buildFields(){const host=$('[data-filter-fields]');host.replaceChildren();for(const cfg of filterConfig){const details=create('details','shop-filter');const summary=create('summary','',cfg.label);details.append(summary);if(cfg.type==='select'){const select=create('select');select.name=cfg.name;if(cfg.name==='branch')cfg.options.push(...branches.map(branch=>[branch.id,branch.name]));for(const [value,title] of cfg.options){const option=new Option(title,value);select.append(option);}details.append(select);}else{const range=create('div','shop-range');for(const [name,label] of cfg.fields){const item=create('label');item.textContent=label;const input=create('input');input.type='number';input.name=name;input.min='0';input.step='1';input.inputMode='numeric';item.append(input);range.append(item);}details.append(range);}host.append(details);}}
function read(){const p=new URLSearchParams(location.search);for(const el of form.elements){if(!el.name)continue;el.value=p.get(el.name)||'';}}
function apply(){const params=new URLSearchParams(location.search);for(const el of form.elements){if(!el.name)continue;const value=String(el.value||'').trim();if(value)params.set(el.name,value);else params.delete(el.name);}history.replaceState({...history.state,catalogScroll:window.scrollY},'',location.pathname+(params.size?'?'+params:''));render(true);}
function restore(animate=false){read();syncTabs();render(animate);}
function reset(){for(const key of Object.keys(labels)) new URLSearchParams(location.search).delete(key); form.reset(); const p=new URLSearchParams(location.search); for(const key of Object.keys(labels)) p.delete(key); history.replaceState(null,'',location.pathname+(p.size?'?'+p:'')); restore(true);}
function card(product){
  const article=create('article','shop-card');
  const a=create('a','shop-card-link');
  const ret=location.pathname+location.search;
  a.href='/product/'+encodeURIComponent(product.slug)+'?from='+encodeURIComponent(ret);
  const visual=create('div','shop-card-image');
  const frames=product.cardPhotos?.length?product.cardPhotos:product.photos;
  const img=create('img');
  img.src=frames[0]; img.alt=product.name; img.loading='lazy'; img.decoding='async';
  visual.append(img);
  if(frames[1]){
    const second=create('img','shop-card-alt');
    second.src=frames[1]; second.alt=''; second.loading='lazy'; second.decoding='async';
    visual.append(second);
    visual.classList.add('has-alt');
  }
  a.append(visual,create('h2','shop-card-name',product.name),create('p','shop-card-price',product.price==null?'Цена уточняется':money(product.price)));
  if(product.condition==='used') a.append(create('p','shop-card-condition','Бывшее в употреблении'));
  const heart=create('button','shop-heart');
  heart.type='button'; heart.dataset.topic='favorites'; heart.setAttribute('aria-label','Добавить в избранное'); heart.setAttribute('aria-haspopup','dialog');
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg'); icon.setAttribute('class','icon'); icon.setAttribute('aria-hidden','true');
  const use=document.createElementNS(icon.namespaceURI,'use'); use.setAttribute('href','/site/icons/home.svg#heart'); icon.append(use); heart.append(icon);
  article.append(a,heart);
  return article;
}
function render(animate=false){
  if(!loaded) return;
  window.clearTimeout(render._timer);
  const resultsHost=$('.shop-results');
  const commit=()=>{
  const p=new URLSearchParams(location.search), result=selectProducts(products,p,location.pathname);
  const group=routeCollections[location.pathname]||p.get('collection');
  const title=categories[p.get('category')]||collections[group]||(location.pathname==='/collections'?'Коллекции':'Каталог украшений');
  document.title=title+' — Ювелирный Маркет';
  for(const el of [$('[data-count]'),$('[data-count-mobile]')]) el.textContent=result.length+' изделий';
  grid.replaceChildren(...result.map(card));
  syncTabs();
  grid.classList.toggle('is-compact',p.get('view')==='compact');
  for(const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed',String(b.dataset.view===(p.get('view')==='compact'?'compact':'large')));
  const active=$('[data-active-filters]'); active.replaceChildren();
  for(const [key,label] of Object.entries(labels)){
    if(!p.get(key)) continue;
    const field=form.elements.namedItem(key);
    if(!field) continue;
    const val=field?.tagName==='SELECT' ? field.selectedOptions[0]?.textContent : p.get(key);
    const b=create('button','shop-chip',label+': '+val+' ×'); b.type='button';
    b.addEventListener('click',()=>{field.value=''; apply();});
    active.append(b);
  }
  active.hidden=!active.childElementCount;
  status.hidden=ready&&result.length>0;
  status.textContent=ready?'По заданным параметрам ничего не найдено. Измените или сбросьте фильтры.':'Ассортимент пока не опубликован.';
  };
  if(!animate || matchMedia('(prefers-reduced-motion: reduce)').matches){
    commit();
    resultsHost?.classList.remove('is-updating');
  } else {
    resultsHost?.classList.add('is-updating');
    window.clearTimeout(render._timer);
    render._timer=window.setTimeout(()=>{
      commit();
      requestAnimationFrame(()=>resultsHost?.classList.remove('is-updating'));
    },120);
  }
}
grid.addEventListener('click',event=>{if(event.target.closest('a.shop-card-link')) history.replaceState({...history.state,catalogScroll:window.scrollY},'',location.href);});
form.addEventListener('submit',e=>{e.preventDefault(); apply();});
form.addEventListener('input',apply); form.addEventListener('change',apply); $('[data-reset]').addEventListener('click',reset); window.addEventListener('popstate',()=>restore(true));
for(const b of document.querySelectorAll('[data-view]')) b.addEventListener('click',()=>{const p=new URLSearchParams(location.search); if(b.dataset.view==='compact') p.set('view','compact'); else p.delete('view'); history.replaceState(null,'',location.pathname+(p.size?'?'+p:'')); render();});
function relocate(){ if(mobile.matches) mobileHost.append(form); else { if(dialog.open) dialog.close(); desktopHost.append(form); } }
mobile.addEventListener('change',relocate); relocate();
$('[data-open-filters]').addEventListener('click',()=>{dialog.showModal(); dialog.classList.add('is-visible');});
for(const b of document.querySelectorAll('[data-close-filters]')) b.addEventListener('click',()=>{dialog.classList.remove('is-visible'); dialog.close();});
dialog.addEventListener('close',()=>dialog.classList.remove('is-visible'));
$('[data-back]').addEventListener('click',e=>{if(document.referrer&&new URL(document.referrer).origin===location.origin&&history.length>1){e.preventDefault(); document.documentElement.classList.add('is-page-leaving'); setTimeout(()=>history.back(), matchMedia('(prefers-reduced-motion: reduce)').matches?0:170);}});
try {
  const response=await fetch('/api/catalog',{cache:'no-store'});
  if(!response.ok) throw Error('catalog');
  const data=await response.json();
  products=data.products; branches=data.branches; ready=data.ready; $('[data-demo]').hidden=!data.demo; loaded=true;
  buildFields();
  $('#catalog-suggestions').replaceChildren(...products.map(p=>new Option(p.name,p.name)));
  restore();
  const scroll=history.state?.catalogScroll;
  if(Number.isFinite(scroll)) requestAnimationFrame(()=>window.scrollTo({top:scroll,behavior:'instant'}));
} catch {
  loadFailed=true;
  status.textContent='Не удалось загрузить каталог. Обновите страницу и попробуйте снова.';
}
