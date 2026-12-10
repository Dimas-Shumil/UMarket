import {actionButton} from './button-motion.js';
import {bindFavorite,bindCart} from './shopping-ui.js';
import {productCard} from './product-card.js';
import {categories,money,safeCatalogReturn,productHref} from './catalog-model.js';
const $=s=>document.querySelector(s), root=$('[data-product]'),status=$('[data-product-status]');
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const back=$('[data-product-back]');
back.href=safeCatalogReturn(new URLSearchParams(location.search).get('from'));
if(back.pathname==='/favorites') back.textContent='Назад в избранное';
if(back.pathname==='/cart') back.textContent='Назад в корзину';
back.addEventListener('click',e=>{
  if(document.referrer===new URL(back.href, location.origin).href && history.length>1){
    e.preventDefault();
    document.documentElement.classList.add('is-page-leaving');
    setTimeout(()=>history.back(),matchMedia('(prefers-reduced-motion: reduce)').matches?0:170);
  }
});
function section(title,content,open=false){const d=el('details','product-detail');d.open=open;d.append(el('summary','',title),content);return d;}
function facts(entries){const dl=el('dl','product-facts');for(const [k,v] of entries){if(v==null||v==='')continue;dl.append(el('dt','',k),el('dd','',v));}return dl;}
function renderRelated(related) {
  const host = $('[data-related]'), grid = $('[data-related-grid]');
  if (!host || !grid || !related?.length) return;
  grid.replaceChildren(...related.map(product => productCard(product, back.pathname + back.search)));
  host.hidden = false;
}
function render(product,branches,demo){
  document.title=product.name+' — Ювелирный Маркет';
  if(demo) root.append(el('p','shop-demo','Демонстрационное изделие · изображение и характеристики не являются коммерческим предложением'));
  const layout=el('div','product-layout'), media=el('div','product-media'), gallery=el('div','product-gallery');
  gallery.setAttribute('aria-label','Фотографии изделия');
  const dots=el('div','product-gallery-dots');
  const photoDialog=$('#photo-dialog'), zoom=$('[data-zoom-image]');
  product.photos.forEach((url,i)=>{
    const button=el('button','product-photo');
    button.type='button';
    button.setAttribute('aria-label','Увеличить: '+(product.photoLabels?.[i] || 'фото '+(i+1)));
    const img=el('img');
    img.src=url; img.alt=product.name+' — '+(product.photoLabels?.[i] || 'фото '+(i+1));
    if(i) img.loading='lazy';
    img.addEventListener('error', () => { button.disabled = true; button.replaceChildren(el('span','shop-photo-placeholder','Фото недоступно')); }, { once: true });
    button.append(img);
    button.addEventListener('click',()=>{zoom.src=product.largePhotos?.[i]||url; zoom.alt=img.alt; photoDialog.showModal();});
    gallery.append(button);
    const dot=el('button','dot');
    dot.type='button';
    dot.setAttribute('aria-label','Фото '+(i+1));
    if(!i) dot.setAttribute('aria-current','true');
    dot.addEventListener('click',()=>gallery.scrollTo({left:button.offsetLeft-gallery.firstElementChild.offsetLeft,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'}));
    dots.append(dot);
  });
  gallery.addEventListener('scroll',()=>{
    const index=Math.round(gallery.scrollLeft/Math.max(1,gallery.clientWidth));
    [...dots.children].forEach((button,i)=>i===index?button.setAttribute('aria-current','true'):button.removeAttribute('aria-current'));
  },{passive:true});
  if (product.photos.length) media.append(gallery);
  else {
    const placeholder = el('div','product-photo');
    placeholder.append(el('span','shop-photo-placeholder','Нет фото'));
    media.append(placeholder);
  }
  if (product.photos.length > 1) media.append(dots, el('p','product-photo-note','Листайте галерею и открывайте фото крупнее.'));
  const info=el('div','product-info');
  const cat=el('a','product-category',product.categoryName || categories[product.category]);
  cat.href='/catalog?category='+encodeURIComponent(product.category);
  info.append(cat,el('h1','',product.name),el('p','product-sku','Артикул: '+product.sku),el('p','product-price',product.price==null?'Цена уточняется':money(product.price)));
  if(product.condition==='used') info.append(el('p','product-used','Бывшее в употреблении'));
  const actions=el('div','product-actions');
  const buy=actionButton('В корзину',false); bindCart(buy,product);
  const fitting=actionButton('Записаться на примерку',true,demo?'/fitting?product='+encodeURIComponent(product.slug):'/fitting?item='+encodeURIComponent(product.itemId??''));
  actions.append(buy);
  if (demo || product.itemId) actions.append(fitting);
  const favorite=el('button','product-favorite','В избранное');
  favorite.type='button'; bindFavorite(favorite,product,true);
  actions.append(favorite);
  info.append(actions,el('p','product-note',demo ? 'Демонстрационная корзина и примерка.' : 'Войдите в аккаунт, чтобы открыть свою корзину на другом устройстве. Оформление заказа пока недоступно.'));
  info.append(section('Характеристики',facts([
    ['Металл',product.metal],['Цвет',product.color],['Проба',product.fineness],['Размер',product.size == null ? null : [product.size, product.sizeUnit].filter(Boolean).join(' ')],['Вес',product.weight==null?null:product.weight+' г'],['Вставки',product.stones],['Состояние',product.condition==='used'?'Бывшее в употреблении':'Новое'],['Производитель',product.manufacturer],['Огранка',product.cut],
  ]),true));
  if (product.stoneDetails?.length) {
    const details = el('div');
    for (const stone of product.stoneDetails) details.append(facts([
      ['Вставка', stone.kind], ['Количество', stone.quantity], ['Масса, кар.', stone.carats],
      ['Огранка', stone.cut], ['Цвет', stone.color], ['Чистота', stone.clarity],
    ]));
    info.append(section('Вставки', details));
  }
  if(product.condition==='used') info.append(section('Состояние и комплектность',facts([
    ['Состояние',product.conditionDescription||'Не указано'],['Дефекты',product.defects||'Не указаны'],['Комплектность',product.completeness||'Не указана'],
  ]),true));
  const avail=el('div','product-availability');
  if(product.branches.length){
    for(const id of product.branches){const branch=branches.find(b=>b.id===id); if (branch) {
      avail.append(el('p','',branch.name + (demo ? ' — тестовое наличие' : ' — в наличии')));
      if (!demo && branch.address && branch.name !== branch.address) avail.append(el('p','',[branch.city, branch.address].filter(Boolean).join(', ')));
    }}
  } else avail.append(el('p','','Данные о наличии отсутствуют.'));
  info.append(section('Наличие в магазинах',avail,!demo));
  if(product.description) info.append(section('Описание',el('p','',product.description)));
  if(product.documents?.length){const list=el('ul'); for(const doc of product.documents){list.append(el('li','',doc.title));} info.append(section('Документы',list));}
  const serviceLinks=el('div','product-actions'); for(const [label,href] of [['Доставка и оплата','/delivery'],['Гарантии и возвраты','/guarantees-returns']]) { const link=el('a','text-link',label); link.href=href; serviceLinks.append(link); } info.append(section('Доставка, оплата и возврат',serviceLinks));
  layout.append(media,info);
  root.append(layout);
  status.hidden=true;
}
async function load() {
  const slug = location.pathname.split('/').filter(Boolean).at(-1);
  const item = new URLSearchParams(location.search).get('item');
  const target = '/api/catalog/' + slug + (item !== null ? '?' + new URLSearchParams({ item }) : '');
  status.hidden = false;
  status.textContent = 'Загрузка изделия…';
  try {
    const response = await fetch(target, { cache: 'no-store' });
    if (response.status === 404) {
      const data = await response.json();
      status.textContent = item !== null ? 'Выбранный экземпляр недоступен.' : 'Изделие не найдено или ещё не опубликовано.';
      if (data.alternative) {
        const link = el('a','text-link','Открыть доступный экземпляр');
        link.href = productHref({ slug: decodeURIComponent(slug) }, back.pathname + back.search);
        status.append(' ', link);
      }
      return;
    }
    if (response.status === 400) {
      status.textContent = 'Некорректная ссылка на изделие.';
      return;
    }
    if (!response.ok) throw new Error('product');
    const data = await response.json();
    root.replaceChildren();
    render(data.product,data.branches,data.demo);
    renderRelated(data.related);
  } catch {
    const retry = actionButton('Повторить', false);
    retry.addEventListener('click', load);
    status.hidden = false;
    status.replaceChildren('Не удалось загрузить изделие. ', retry);
  }
}
load();
