import {productCard} from './product-card.js';
import {categories,collections,routeCollections,catalogTabKey,catalogTabDestination} from './catalog-model.js';
const $=s=>document.querySelector(s),create=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const form=$('#catalog-filters'),grid=$('[data-products]'),status=$('[data-catalog-status]'),desktopHost=$('[data-filter-host]'),mobileHost=$('[data-mobile-filter-host]'),dialog=$('#catalog-filter-dialog');
const mobile=matchMedia('(max-width: 900px)');
let catalog, pending, revision = 0, timer;
const categoryNames = Object.assign(Object.create(null), categories);
const collectionNames = Object.assign(Object.create(null), collections);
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
  if(!link||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||link.target||link.hasAttribute('download'))return;
  const target=new URL(link.href,location.href);
  if(target.origin!==location.origin)return;
  event.preventDefault();
  const destination=catalogTabDestination(location,target);
  if(destination===location.pathname+location.search)return;
  history.replaceState({...history.state,catalogScroll:window.scrollY},'',location.href);
  history.pushState({catalogScroll:window.scrollY},'',destination);
  syncTabs();
  load();
});
syncTabs();
const labels={sort:'Сортировка',category:'Тип изделия',metal:'Металл',color:'Цвет металла',fineness:'Проба',stones:'Вставка',size:'Размер',condition:'Состояние',branch:'Наличие',min:'Цена от',max:'Цена до',weightMin:'Вес от',weightMax:'Вес до',q:'Поиск'};
const filterConfig=[
  {name:'sort', label:'Сортировка', type:'select', options:[['','По умолчанию'],['price-asc','По цене: сначала ниже'],['price-desc','По цене: сначала выше'],['name','По названию'],['new','Сначала новинки']]},
  {name:'category', label:'Тип изделия', type:'select', options:[['','Все типы'],...Object.entries(categories).map(([v,t])=>[v,t])]},
  {name:'metal', label:'Металл', type:'select', options:[['','Любой металл'],['Золото','Золото'],['Серебро','Серебро'],['Платина','Платина']]},
  {name:'color', label:'Цвет металла', type:'select', options:[['','Любой цвет'],['Жёлтый','Жёлтый'],['Белый','Белый'],['Красный','Красный']]},
  {name:'fineness', label:'Проба', type:'select', options:[['','Любая проба'],['585','585'],['750','750'],['925','925']]},
  {name:'stones', label:'Вставка', type:'select', options:[['','Любые вставки'],['Бриллианты','Бриллианты'],['Цветные камни','Цветные камни'],['Жемчуг','Жемчуг'],['Без вставок','Без вставок'],['Перламутр','Перламутр']]},
  {name:'size', label:'Размер', type:'select', options:[['','Любой размер'],['16','16'],['16.5','16,5'],['17','17'],['18','18'],['45','45 см'],['50','50 см']]},
  {name:'condition', label:'Состояние', type:'select', options:[['','Любое состояние'],['new','Новое'],['used','Бывшее в употреблении']]},
  {name:'branch', label:'Наличие', type:'select', options:[['','Во всех филиалах']]},
  {name:'price', label:'Цена', type:'range', fields:[['min','От'],['max','До']]},
  {name:'weight', label:'Вес', type:'range', fields:[['weightMin','От'],['weightMax','До']]},
];
const selects = new Map();
function buildFields() {
  const host = $('[data-filter-fields]');
  for (const cfg of filterConfig) {
    const details = create('details','shop-filter');
    details.append(create('summary','',cfg.label));
    if (cfg.type === 'select') {
      const select = create('select');
      select.name = cfg.name;
      for (const [value,title] of cfg.options) select.append(new Option(title,value));
      selects.set(cfg.name, select);
      details.append(select);
    } else {
      const range = create('div','shop-range');
      for (const [name,label] of cfg.fields) {
        const item = create('label','',label);
        const input = create('input');
        input.type = 'number';
        input.name = name;
        input.min = '0';
        input.step = name.startsWith('weight') ? '0.001' : '0.01';
        input.inputMode = 'decimal';
        item.append(input);
        range.append(item);
      }
      details.append(range);
    }
    host.append(details);
  }
}
function addOption(name, value, title = value) {
  const select = selects.get(name);
  if (value != null && value !== '' && ![...select.options].some(option => option.value === String(value))) {
    select.append(new Option(title, value));
  }
}
function restoreFields() {
  const params = new URLSearchParams(location.search);
  for (const field of form.elements) {
    if (!field.name) continue;
    const value = params.get(field.name) || '';
    if (selects.has(field.name)) addOption(field.name, value, field.name === 'category' && catalog && !catalog.demo && !Object.hasOwn(categoryNames,value) ? value + ' (недоступно)' : value);
    field.value = value;
  }
}
function setUrl(params) {
  history.replaceState({ ...history.state, catalogScroll: window.scrollY }, '', location.pathname + (params.size ? '?' + params : ''));
}
function apply() {
  const params = new URLSearchParams(location.search);
  for (const field of form.elements) {
    if (!field.name) continue;
    const value = field.value.trim();
    if (value) params.set(field.name, value);
    else params.delete(field.name);
  }
  if (params.toString() === new URLSearchParams(location.search).toString()) return;
  setUrl(params);
  load(240);
}
function displayView() {
  const compact = new URLSearchParams(location.search).get('view') === 'compact';
  grid.classList.toggle('is-compact', compact);
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === (compact ? 'compact' : 'large')));
  }
}
function render(data) {
  const params = new URLSearchParams(location.search);
  for (const branch of data.branches) {
    addOption('branch', branch.id, branch.name);
    const option = [...selects.get('branch').options].find(option => option.value === branch.id);
    if (option) option.textContent = branch.name;
  }
  if (!data.demo && data.categories) {
    for (const key of Object.keys(categoryNames)) delete categoryNames[key];
    selects.get('category').replaceChildren(new Option('Все типы',''));
  }
  if (!data.demo && data.collections) {
    for (const key of Object.keys(collectionNames)) delete collectionNames[key];
    for (const link of tabs.querySelectorAll('[data-dynamic-collection]')) link.remove();
    for (const group of data.collections) {
      collectionNames[group.slug] = group.name;
      if (Object.hasOwn(collections,group.slug)) continue;
      const link=create('a','',group.name); link.href='/catalog?collection='+encodeURIComponent(group.slug);
      link.dataset.dynamicCollection=''; tabs.append(link);
    }
    syncTabs();
  }
  for (const category of data.categories ?? []) {
    categoryNames[category.slug] = category.name;
    addOption('category', category.slug, category.name);
  }
  for (const key of ['metal', 'color', 'fineness', 'stones', 'size']) {
    for (const value of data.facets?.[key] ?? []) addOption(key, value);
  }
  restoreFields();
  const group = routeCollections[location.pathname] || params.get('collection');
  const title = categoryNames[params.get('category')] || (collectionNames[group] || '') || (location.pathname === '/collections' ? 'Коллекции' : 'Каталог украшений');
  document.title = title + ' — Ювелирный Маркет';
  const products = data.products;
  const suggestions = [...new Set(products.slice(0, 40).map(product => product.name))];
  $('[data-demo]').hidden = !data.demo;
  for (const host of [$('[data-count]'), $('[data-count-mobile]')]) host.textContent = products.length + ' изделий';
  grid.replaceChildren(...products.map(product => productCard(product)));
  $('#catalog-suggestions').replaceChildren(...suggestions.map(name => new Option(name, name)));
  const active = $('[data-active-filters]');
  active.replaceChildren();
  for (const [key,label] of Object.entries(labels)) {
    const field = form.elements.namedItem(key);
    if (!params.get(key) || !field) continue;
    const value = field.selectedOptions?.[0]?.textContent || params.get(key);
    const chip = create('button','shop-chip',label + ': ' + value + ' ×');
    chip.type = 'button';
    chip.addEventListener('click', () => {
      const next = new URLSearchParams(location.search);
      next.delete(key);
      setUrl(next);
      restoreFields();
      load();
    });
    active.append(chip);
  }
  active.hidden = !active.childElementCount;
  status.hidden = products.length > 0;
  const filtered = Object.keys(labels).some(key => key !== 'sort' && params.has(key)) || Boolean(group);
  status.textContent = filtered ? 'По заданным параметрам ничего не найдено. Измените или сбросьте фильтры.' : 'Ассортимент пока не опубликован.';
  displayView();
}
function load(delay = 0) {
  const request = ++revision;
  pending?.abort();
  window.clearTimeout(timer);
  grid.setAttribute('aria-busy','true');
  $('.shop-results')?.classList.add('is-updating');
  if (!catalog) status.textContent = 'Загрузка каталога…';
  timer = window.setTimeout(async () => {
    const controller = new AbortController();
    pending = controller;
    const params = new URLSearchParams(location.search);
    const group = routeCollections[location.pathname];
    if (group) params.set('collection', group);
    params.delete('view');
    params.delete('item');
    params.set('facets', '1');
    try {
      const response = await fetch('/api/catalog?' + params, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('catalog');
      const data = await response.json();
      if (request !== revision) return;
      const scroll = !catalog && history.state?.catalogScroll;
      catalog = data;
      render(data);
      if (Number.isFinite(scroll)) requestAnimationFrame(() => window.scrollTo({ top: scroll, behavior: 'instant' }));
    } catch {
      if (request !== revision) return;
      grid.replaceChildren();
      for (const host of [$('[data-count]'), $('[data-count-mobile]')]) host.textContent = '';
      status.hidden = false;
      const retry = create('button','shop-chip','Повторить');
      retry.type = 'button';
      retry.addEventListener('click', () => load());
      status.replaceChildren('Не удалось загрузить каталог. ', retry);
    } finally {
      if (request === revision) {
        grid.removeAttribute('aria-busy');
        $('.shop-results')?.classList.remove('is-updating');
      }
    }
  }, delay);
}
buildFields();
restoreFields();
displayView();
grid.addEventListener('click',event=>{if(event.target.closest('a.shop-card-link')) history.replaceState({...history.state,catalogScroll:window.scrollY},'',location.href);});
form.addEventListener('submit', event => { event.preventDefault(); apply(); });
form.addEventListener('input', apply);
form.addEventListener('change', apply);
$('[data-reset]').addEventListener('click', () => {
  const params = new URLSearchParams(location.search);
  for (const key of Object.keys(labels)) params.delete(key);
  setUrl(params);
  restoreFields();
  load();
});
window.addEventListener('popstate', () => { restoreFields(); syncTabs(); displayView(); load(); });
window.addEventListener('pageshow', event => { if (event.persisted) { restoreFields(); syncTabs(); load(); } });
for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => {
  const params = new URLSearchParams(location.search);
  if (button.dataset.view === 'compact') params.set('view','compact'); else params.delete('view');
  setUrl(params);
  displayView();
});
function relocate(){ if(mobile.matches) mobileHost.append(form); else { if(dialog.open) dialog.close(); desktopHost.append(form); } }
mobile.addEventListener('change',relocate); relocate();
$('[data-open-filters]').addEventListener('click',()=>{dialog.showModal(); dialog.classList.add('is-visible');});
for(const b of document.querySelectorAll('[data-close-filters]')) b.addEventListener('click',()=>{dialog.classList.remove('is-visible'); dialog.close();});
dialog.addEventListener('close',()=>dialog.classList.remove('is-visible'));
$('[data-back]').addEventListener('click',e=>{if(document.referrer&&new URL(document.referrer).origin===location.origin&&history.length>1){e.preventDefault(); document.documentElement.classList.add('is-page-leaving'); setTimeout(()=>history.back(), matchMedia('(prefers-reduced-motion: reduce)').matches?0:170);}});
load();
