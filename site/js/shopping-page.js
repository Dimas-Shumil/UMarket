import { demoCatalog } from './catalog-mode.js';
import {shopping,cartSummary} from './shopping-state.js';
import {make,fetchCatalog,bindCart,itemRow} from './shopping-ui.js';
import {productCard} from './product-card.js';
import {actionButton} from './button-motion.js';
import {saveQuote} from './checkout-model.js';
import {money} from './catalog-model.js';
const root=document.querySelector('[data-shopping-page]');
let catalog=null,failed=false,revision=0;
let requestedCart = '';
const current=()=>location.pathname==='/cart'?'cart':'favorites';
function link(text,href,cls='text-link') {const a=make('a',cls,text);a.href=href;return a;}
function empty(kind) {
  const box=make('section','shopping-empty');
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('class','icon');icon.setAttribute('aria-hidden','true');
  const use=document.createElementNS(icon.namespaceURI,'use');use.setAttribute('href','/site/icons/home.svg#'+(kind==='cart'?'bag':'heart'));icon.append(use);
  box.append(icon,make('h2','',kind==='cart'?'Ваша корзина пока пуста':'В избранном пока ничего нет'),make('p','shopping-meta',kind==='cart'?'Выберите украшения в каталоге.':'Сохраняйте украшения, которые вам понравились, чтобы вернуться к ним позже.'),actionButton('Перейти в каталог',true,'/catalog'));return box;
}
function render() {
  const kind=current(), state=shopping.get(), ids=state[kind], title=kind==='cart'?'Корзина':'Избранное';
  if (!demoCatalog) catalog = shopping.catalog(kind);
  document.title=title+' — Ювелирный Маркет';
  const head=make('div','shopping-heading');const group=make('div');group.append(make('h1','',title),make('p','shopping-meta',ids.length+' '+(['изделий','изделие','изделия','изделия','изделия'][ids.length%100>=11&&ids.length%100<=14?0:Math.min(ids.length%10,5)]||'изделий')));head.append(group,link('Перейти в каталог','/catalog'));root.replaceChildren(head);
  const tabs=make('nav','shopping-tabs');tabs.setAttribute('aria-label','Покупательские разделы');for(const [path,name] of [['favorites','Избранное'],['cart','Корзина']]){const a=link(name,'/'+path,'');if(kind===path)a.setAttribute('aria-current','page');tabs.append(a);}root.append(tabs);
  if(!shopping.persistent)root.append(make('p','shopping-meta','Хранилище браузера недоступно. Изменения действуют только на этой странице.'));
  if(failed){const error=make('div','shopping-empty');error.append(make('p','','Не удалось загрузить изделия. Сохранённый список не удалён.'));const retry=actionButton('Повторить',false);retry.addEventListener('click',load);error.append(retry);root.append(error);return;}
  if(!catalog){root.append(make('p','shopping-meta','Загрузка изделий…'));return;}
  if(catalog.demo)root.append(make('p','shop-demo','Демонстрационные изделия. Покупка, резервирование и оплата недоступны.'));
  if(!ids.length){root.append(empty(kind));return;}
  if(kind==='favorites'){
    const grid=make('div','shop-grid shopping-favorites');
    const products=new Map(catalog.products.map(p=>[p.slug,p]));
    for(const id of ids){const p=products.get(id);if(p){const card=productCard(p);const actions=make('div','product-actions shopping-card-actions');const button=actionButton('В корзину',false);bindCart(button,p);actions.append(button);card.append(actions);grid.append(card);}else{const card=make('article','shopping-missing');card.append(make('p','','Изделие больше недоступно'));const remove=make('button','shopping-text-button','Удалить из избранного');remove.addEventListener('click',()=>shopping.change('favorites',id,'remove'));card.append(remove);grid.append(card);}}
    root.append(grid);return;
  }
  const {items,total,blocked}=cartSummary(ids,catalog.products),layout=make('div','shopping-layout'),list=make('section','shopping-list');list.setAttribute('aria-label','Изделия в корзине');list.append(...items.map(item=>itemRow(item,catalog.branches)));
  const summary=make('aside','shopping-summary product-actions');summary.append(make('h2','','Ваш заказ'));
  const cost=make('p','shopping-total');cost.append(make('span','','Изделия к оформлению'),make('strong','',money(total)));summary.append(cost);
  const delivery=make('p','shopping-total shopping-meta');delivery.append(make('span','','Доставка'),make('span','','При оформлении'));summary.append(delivery);
  const result=make('p','shopping-total shopping-total--final');result.append(make('span','','Итого за изделия'),make('strong','',money(total)));summary.append(result);
  if(blocked)summary.append(make('p','shopping-unavailable','Некоторые экземпляры недоступны.'));
  const allowed=catalog.demo===true&&catalog.ready===true&&!blocked&&items.length>0;
  const checkout=actionButton('Оформить заказ',true,allowed?'/checkout':null);if(!allowed)checkout.disabled=true;
  if(allowed)checkout.addEventListener('click',()=>{try{saveQuote(sessionStorage,{items,total,blocked});}catch{}});
  if (catalog.demo) summary.append(checkout, make('p', 'shopping-meta', 'Демонстрационное оформление без регистрации. Оплата не производится.'));
  else summary.append(actionButton('Посмотреть состав заказа', true, '/checkout'), make('p', 'shopping-meta', 'Оформление заказа пока недоступно.'));
  summary.append(make('p','shopping-meta','Доставка по России · Самовывоз'));
  layout.append(list,summary);root.append(layout,link('Продолжить покупки','/catalog'));
}
async function load() {
  if (!demoCatalog) { render(); return; }
  const request = ++revision;
  const ids = shopping.get().cart;
  requestedCart = JSON.stringify(ids);
  failed = false;
  catalog = null;
  render();
  try {
    const data = await fetchCatalog();
    if (request !== revision) return;
    catalog = data;
  } catch {
    if (request !== revision) return;
    failed = true;
  }
  render();
}
function navigate(){void load();window.scrollTo({top:0,behavior:'instant'});root.querySelector('h1')?.setAttribute('tabindex','-1');root.querySelector('h1')?.focus({preventScroll:true});}
window.addEventListener('shopping:change',()=>{
 const focused=document.activeElement;const inside=root.contains(focused);const id=focused?.dataset.favoriteId||focused?.dataset.cartId;const attr=focused?.dataset.favoriteId?'favoriteId':'cartId';
 if (demoCatalog && current() === 'cart' && requestedCart !== JSON.stringify(shopping.get().cart)) void load();
 else render();
 if(inside){const next=id?[...root.querySelectorAll('[data-favorite-id],[data-cart-id]')].find(el=>el.dataset[attr]===id):null;const target=next||root.querySelector('.shopping-tabs [aria-current]');target?.focus({preventScroll:true});}
});window.addEventListener('shopping:navigate',navigate);window.addEventListener('popstate',navigate);load();
