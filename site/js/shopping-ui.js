import {shopping,canAdd,cartSummary} from './shopping-state.js';
import {money} from './catalog-model.js';
import {actionButton} from './button-motion.js';
export const make = (tag, cls, text) => {const e=document.createElement(tag); if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
const label = (button,text) => button.setLabel ? button.setLabel(text) : button.textContent=text;
let activeCatalog = null;
let drawer, drawerTrigger, drawerTriggerId;
const shoppingPaths = ['/favorites','/cart'];
export async function fetchCatalog() {
  const response=await fetch('/api/catalog',{cache:'no-store'});
  if(!response.ok) throw Error('catalog');
  const data=await response.json();
  if(!Array.isArray(data.products)||!Array.isArray(data.branches)) throw Error('catalog');
  activeCatalog=data;
  return data;
}
export function bindFavorite(button,product,text=false) {
  button.dataset.favoriteId=product.slug;
  if(text) button.dataset.favoriteText='true';
  button.addEventListener('click',()=>{shopping.change('favorites',product.slug,'toggle');announce(shopping.get().favorites.includes(product.slug)?'Добавлено в избранное':'Удалено из избранного');});
  syncButton(button,shopping.get());
}
export function bindCart(button,product) {
  button.dataset.cartId=product.slug;
  button.dataset.cartAllowed=String(canAdd(product));
  button.addEventListener('click',()=>{
    if(!canAdd(product)) return;
    const exists=shopping.get().cart.includes(product.slug);
    if(!exists) shopping.change('cart',product.slug,'add');
    announce(exists?'Изделие уже в корзине':'Добавлено в корзину');
    openDrawer(button);
  });
  syncButton(button,shopping.get());
}
function syncButton(button,state) {
  if(button.dataset.favoriteId) {
    const selected=state.favorites.includes(button.dataset.favoriteId);
    button.setAttribute('aria-pressed',String(selected));
    button.setAttribute('aria-label',selected?'Удалить из избранного':'Добавить в избранное');
    if(button.dataset.favoriteText) label(button,selected?'В избранном':'В избранное');
    button.querySelector('use')?.setAttribute('href','/site/icons/home.svg#'+(selected?'heart-filled':'heart'));
  }
  if(button.dataset.cartId) {
    const selected=state.cart.includes(button.dataset.cartId);
    button.disabled=button.dataset.cartAllowed!=='true';
    label(button,button.disabled?'Недоступно':selected?'В корзине':'В корзину');
  }
}
function announce(text) {
  const status=document.querySelector('[data-shopping-announcement]');
  if(status) status.textContent=text+(shopping.persistent?'':' · Хранилище браузера недоступно; изменения сохраняются только до закрытия страницы.');
}
function sync() {
  const state=shopping.get();
  for(const button of document.querySelectorAll('[data-favorite-id],[data-cart-id]')) syncButton(button,state);
  for(const link of document.querySelectorAll('[data-shopping-nav]')) {
    const list=link.dataset.shoppingNav;
    const count=state[list].length;
    const badge=link.querySelector('.shopping-count');
    if(badge) {badge.hidden=!count;badge.textContent=String(count);}
    link.setAttribute('aria-label',(list==='cart'?'Корзина':'Избранное')+(count?': '+count:''));
    if(link.closest('.mobile-navigation')) {
      if(location.pathname==='/'+list || (list==='cart'&&location.pathname==='/checkout')) link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
    }
  }
}
export function productLink(product) {
  const a=make('a','shopping-item__name',product.name);
  a.href='/product/'+encodeURIComponent(product.slug)+'?from='+encodeURIComponent(location.pathname+location.search);
  return a;
}
export function itemRow(item,branches=[],compact=false) {
  const {id,product}=item;
  const article=make('article','shopping-item');
  if(product) {
    const photo=make('a','shopping-item__photo'); photo.href=productLink(product).href;
    const img=make('img');img.src=product.cardPhotos?.[0]||product.photos?.[0];img.alt=product.name;img.loading='lazy';photo.append(img);article.append(photo);
  } else article.append(make('div','shopping-item__photo shopping-item__placeholder','Нет фото'));
  const info=make('div','shopping-item__info');
  info.append(product?productLink(product):make('p','shopping-item__name','Изделие недоступно'));
  if(product) {
    info.append(make('p','shopping-meta',[product.metal,product.fineness,product.size?'Размер '+product.size:null].filter(Boolean).join(' · ')));
    if(product.condition==='used') info.append(make('p','shopping-meta','Бывшее в употреблении'));
    if(!compact) {
      const names=branches.filter(b=>product.branches.includes(b.id)).map(b=>b.name);
      if(names.length) info.append(make('p','shopping-meta',names.join(', ')));
    }
    info.append(make('p','shopping-item__price',product.price==null?'Цена уточняется':money(product.price)));
  }
  if(!canAdd(product)) info.append(make('p','shopping-unavailable','Недоступно для оформления'));
  const actions=make('div','shopping-item__actions');
  if(product) {
    const save=make('button','shopping-text-button','Отложить в избранное');save.type='button';
    save.addEventListener('click',()=>{shopping.change('favorites',id,'add');shopping.change('cart',id,'remove');announce('Изделие перенесено в избранное');});actions.append(save);
  }
  const remove=make('button','shopping-text-button','Удалить');remove.type='button';remove.setAttribute('aria-label','Удалить '+(product?.name||'изделие')+' из корзины');
  remove.addEventListener('click',()=>{shopping.change('cart',id,'remove');announce('Изделие удалено из корзины');});actions.append(remove);info.append(actions);article.append(info);return article;
}
function drawDrawer(data) {
  if(!drawer?.open) return;
  const host=drawer.querySelector('[data-drawer-items]'), total=drawer.querySelector('[data-drawer-total]');
  if(!data) {host.replaceChildren(make('p','','Не удалось загрузить изделия.'));total.textContent='—';drawer.querySelector('[data-drawer-warning]').hidden=true;return;}
  const {items,total:sum,blocked}=cartSummary(shopping.get().cart,data.products);
  drawer.querySelector('h2').textContent='Корзина ('+items.length+')';
  host.replaceChildren(...(items.length?items.map(item=>itemRow(item,data.branches,true)):[make('p','shopping-meta','В корзине пока нет изделий.')]));
  total.textContent=money(sum); drawer.querySelector('[data-drawer-warning]').hidden=!blocked;
}
function initDrawer() {
  drawer=make('dialog','shopping-drawer');drawer.setAttribute('aria-labelledby','shopping-drawer-title');
  // Static trusted markup only; product data is rendered with textContent.
  drawer.innerHTML=`<div class="shopping-drawer__inner"><header class="shopping-drawer__head"><h2 id="shopping-drawer-title">Корзина</h2><button class="shopping-close" type="button" aria-label="Закрыть корзину">×</button></header><div class="shopping-drawer__items" data-drawer-items></div><div class="shopping-drawer__bottom product-actions"><p class="shopping-total"><span>Итого за доступные изделия</span><strong data-drawer-total>—</strong></p><p class="shopping-meta" data-drawer-warning hidden>Некоторые изделия недоступны.</p><p class="shopping-meta">Демонстрационная корзина. Изделия не резервируются.</p><a class="button button--solid" href="/cart">Перейти в корзину</a><button type="button" class="button button--outline" data-drawer-continue>Продолжить покупки</button></div></div>`;
  document.body.append(drawer);
  drawer.querySelector('.shopping-close').addEventListener('click',()=>drawer.close());
  const originalLink=drawer.querySelector('a[href="/cart"]');originalLink.replaceWith(actionButton('Перейти в корзину',true,'/cart'));
  const originalContinue=drawer.querySelector('[data-drawer-continue]');const continuation=actionButton('Продолжить покупки',false);originalContinue.replaceWith(continuation);continuation.addEventListener('click',()=>drawer.close());
  let outside=false;drawer.addEventListener('pointerdown',e=>{outside=e.target===drawer;});drawer.addEventListener('click',e=>{if(outside&&e.target===drawer)drawer.close();outside=false;});
  drawer.addEventListener('close',()=>{const target=drawerTrigger?.isConnected?drawerTrigger:[...document.querySelectorAll('[data-cart-id]')].find(button=>button.dataset.cartId===drawerTriggerId);target?.focus({preventScroll:true});});
}
async function openDrawer(trigger) {
  drawerTrigger=trigger;drawerTriggerId=trigger.dataset.cartId;
  document.querySelector('dialog[open]')?.close();
  if(!drawer) initDrawer();
  drawer.showModal();activeCatalog=null;drawer.querySelector('[data-drawer-items]').replaceChildren(make('p','','Загрузка…'));drawer.querySelector('[data-drawer-total]').textContent='—';
  try {const data=await fetchCatalog();drawDrawer(data);} catch {drawDrawer(null);}
}
export function initShoppingUI() {
  const live=make('div','shopping-sr-only');live.dataset.shoppingAnnouncement='';live.setAttribute('role','status');document.body.append(live);
  sync();
  window.addEventListener('shopping:change',()=>{sync();if(drawer?.open)drawDrawer(activeCatalog);});
  window.addEventListener('popstate',sync);
  // Same-document navigation between the two buyer pages only. All other routes use existing navigation.
  document.addEventListener('click',event=>{
    const link=event.target.closest('a[href]');
    if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||link.target||link.hasAttribute('download'))return;
    const target=new URL(link.href,location.href);
    if(target.origin!==location.origin||!shoppingPaths.includes(target.pathname)||!shoppingPaths.includes(location.pathname)||!document.querySelector('[data-shopping-page]'))return;
    event.preventDefault();
    document.querySelector('dialog[open]')?.close();
    if(target.pathname!==location.pathname) {history.pushState({},'',target.pathname);window.dispatchEvent(new Event('shopping:navigate'));sync();}
  },true);
}
