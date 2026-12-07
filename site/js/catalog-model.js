export const categories = {rings:'Кольца',earrings:'Серьги',necklaces:'Колье',pendants:'Подвесы',bracelets:'Браслеты',chains:'Цепи',brooches:'Броши',watches:'Часы',diamonds:'Бриллианты'};
export const collections = {new:'Новинки',exclusive:'Эксклюзив',history:'Украшения с историей',gifts:'Подарки'};
export const routeCollections = {'/exclusive':'exclusive','/history':'history','/gifts':'gifts'};
export const normalize = value => String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё','е').trim();
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2, minimumFractionDigits: 0 });
export function money(value) {
  const kopecks = BigInt(value);
  const fraction = String(kopecks % 100n).padStart(2, '0').replace(/0+$/, '');
  const parts = rubles.formatToParts(kopecks / 100n);
  if (!fraction) return parts.map(part => part.value).join('');
  const end = parts.findLastIndex(part => part.type === 'integer');
  parts.splice(end + 1, 0, { value: ',' + fraction });
  return parts.map(part => part.value).join('');
}
export function comparePrices(a, b, direction = 1) {
  if (a == null || b == null) return Number(a == null) - Number(b == null);
  const left = BigInt(a), right = BigInt(b);
  return left === right ? 0 : (left < right ? -1 : 1) * direction;
}
function priceMatches(value, bound, lower) {
  if (!bound) return true;
  if (value == null || !/^\d+(?:[.,]\d+)?$/.test(bound)) return false;
  const [whole, fraction = ''] = bound.split(/[.,]/);
  const boundary = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  const hasRemainder = /[1-9]/.test(fraction.slice(2));
  return lower ? BigInt(value) >= boundary + BigInt(hasRemainder) : BigInt(value) <= boundary;
}
const diamond = ['Бриллиант', 'Бриллианты'];
const colored = ['Цветной камень', 'Цветные камни', 'Изумруд', 'Рубин', 'Сапфир', 'Аметист', 'Топаз'];
function matchesStone(item, filter) {
  if (!filter) return true;
  const stones = item.stoneKinds ?? (item.stones === 'Без вставок' ? [] : [item.stones]);
  if (filter === 'Без вставок') return stones.length === 0;
  const kinds = filter === 'Бриллианты' ? diamond : filter === 'Цветные камни' ? colored : [filter];
  return stones.some(stone => kinds.some(kind => normalize(stone) === normalize(kind)));
}
export function selectProducts(products, params, pathname='/catalog') {
  const p = key => params.get(key) || '';
  const group = routeCollections[pathname] || p('collection');
  const bound = (key, value, lower) => !p(key) || (value != null && Number.isFinite(Number(p(key))) && Number(p(key))>=0 && (lower?value>=Number(p(key)):value<=Number(p(key))));
  const terms = normalize(p('q')).split(/\s+/).filter(Boolean);
  const results = products.filter(item => {
    const text = normalize([item.name,item.sku,item.categoryName ?? categories[item.category],item.metal,item.color,item.stones].join(' '));
    return terms.every(term => text.includes(term)) && (!group || item.collections.includes(group)) &&
      ['category','metal','color','fineness','size','condition'].every(key => !p(key) || String(item[key]) === p(key)) &&
      matchesStone(item, p('stones')) && (!p('branch') || item.branches.includes(p('branch'))) &&
      priceMatches(item.price,p('min'),true) && priceMatches(item.price,p('max'),false) &&
      bound('weightMin',item.weight,true) && bound('weightMax',item.weight,false);
  });
  const sort=p('sort');
  if (sort === 'price-asc' || sort === 'price-desc') results.sort((a,b) => comparePrices(a.price, b.price, sort === 'price-asc' ? 1 : -1));
  if(sort==='name') results.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  if(sort==='new') results.sort((a,b)=>Number(b.collections.includes('new'))-Number(a.collections.includes('new')));
  return results;
}
export function productHref(product, from) {
  const params = new URLSearchParams();
  if (product.item) params.set('item', product.item);
  if (from) params.set('from', safeCatalogReturn(from));
  return '/product/' + encodeURIComponent(product.slug) + (params.size ? '?' + params : '');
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
