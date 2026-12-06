export const categories = {rings:'Кольца',earrings:'Серьги',necklaces:'Колье',pendants:'Подвесы',bracelets:'Браслеты',chains:'Цепи',brooches:'Броши',watches:'Часы',diamonds:'Бриллианты'};
export const collections = {new:'Новинки',exclusive:'Эксклюзив',history:'Украшения с историей',gifts:'Подарки'};
export const routeCollections = {'/exclusive':'exclusive','/history':'history','/gifts':'gifts'};
export const normalize = value => String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё','е').trim();
export const money = value => new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2,minimumFractionDigits:0}).format(value/100);
export function selectProducts(products, params, pathname='/catalog') {
  const p = key => params.get(key) || '';
  const group = routeCollections[pathname] || p('collection');
  const bound = (key, value, factor, lower) => !p(key) || (value != null && Number.isFinite(Number(p(key))) && Number(p(key))>=0 && (lower?value>=Number(p(key))*factor:value<=Number(p(key))*factor));
  const term=normalize(p('q'));
  const results=products.filter(item=>{
    const text=normalize([item.name,item.sku,categories[item.category],item.metal,item.color,item.stones].join(' '));
    const stoneMatch=p('stones')==='Цветные камни' ? ['Цветной камень','Изумруд','Рубин','Сапфир','Аметист','Топаз'].includes(item.stones) : item.stones===p('stones');
    return (!term||term.split(/\s+/).every(t=>text.includes(t))) && (!group||item.collections.includes(group)) &&
      ['category','metal','color','fineness','size','condition'].every(key=>!p(key)||String(item[key])===p(key)) &&
      (!p('stones')||stoneMatch) && (!p('branch')||item.branches.includes(p('branch'))) &&
      bound('min',item.price,100,true)&&bound('max',item.price,100,false)&&bound('weightMin',item.weight,1,true)&&bound('weightMax',item.weight,1,false);
  });
  const sort=p('sort');
  if(sort==='price-asc'||sort==='price-desc') results.sort((a,b)=>a.price==null?b.price==null?0:1:b.price==null?-1:(a.price-b.price)*(sort==='price-asc'?1:-1));
  if(sort==='name') results.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  if(sort==='new') results.sort((a,b)=>Number(b.collections.includes('new'))-Number(a.collections.includes('new')));
  return results;
}
export function safeCatalogReturn(value) {
  if(!value) return '/catalog';
  try {const url=new URL(value,'https://local.invalid'); if(url.origin==='https://local.invalid'&&['/catalog','/collections','/exclusive','/history','/gifts','/favorites','/cart'].includes(url.pathname)) return url.pathname+url.search;}catch{}
  return '/catalog';
}

// All storefront collection routes share the same catalog document.
export function catalogTabKey(pathname, params) {
  const group = routeCollections[pathname] || params.get('collection');
  if (Object.hasOwn(collections, group)) return group;
  return pathname === '/collections' ? 'collections' : 'all';
}
export function catalogTabDestination(current, target) {
  const params = new URLSearchParams(current.search);
  params.delete('collection');
  const group = target.searchParams.get('collection');
  if (group) params.set('collection', group);
  return target.pathname + (params.size ? '?' + params : '');
}
