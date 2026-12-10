import { demoCatalog } from './catalog-mode.js';
import {branches as storeDirectory} from './branch-data.js';
import { shopping, canAdd } from './shopping-state.js';
import { make, fetchCatalog } from './shopping-ui.js';
import { money } from './catalog-model.js';
import { actionButton } from './button-motion.js';
import { checkoutSummary, quote, readQuote, saveQuote, QUOTE_KEY, priceChanges, pickupPlan, validateCheckout, paymentStates } from './checkout-model.js';

const root=document.querySelector('[data-checkout]');
const $=selector=>root.querySelector(selector);
const field=id=>document.getElementById(id);
const form=field('checkout-form'), status=$('[data-checkout-status]'), empty=$('[data-checkout-empty]');
const ids=()=>shopping.get().cart;
const key=()=>JSON.stringify([...ids()].sort());
const method=()=>form.querySelector('input[name="method"]:checked')?.value;
const fields=['firstName','lastName','phone','email','branch','region','city','postal','street','house','apartment','comment','deliveryComment','consent'];
let catalog, summary, accepted, changes=[], busy=false, loading=false, failed=false, complete=false, revision=0, cartKey=key(), attempted=false;
if (demoCatalog) { try {accepted=readQuote(sessionStorage,ids());} catch {accepted=null;} }
const submit=actionButton('Завершить демо-оформление',true);submit.type='submit';submit.disabled=true;$('[data-submit-host]').append(submit);
const mobileSubmit=actionButton('Завершить демо-оформление',true);mobileSubmit.type='submit';mobileSubmit.disabled=true;$('[data-mobile-submit]').append(mobileSubmit);
$('[data-complete-actions]').append(actionButton('Продолжить покупки',true,'/catalog'),actionButton('Вернуться в корзину',false,'/cart'));
function text(sel,value){$(sel).textContent=value;}
function showStatus(message=''){status.textContent=message;status.hidden=!message;}
function updateButtons(){
  const disabled=busy||loading||failed||complete||!summary?.allowed||changes.length>0;
  for(const button of [submit,mobileSubmit]){button.disabled=disabled;button.setLabel(busy?'Проверяем изделия…':'Завершить демо-оформление');}
  $('[data-accept-price]').disabled=busy||loading||failed;
  form.setAttribute('aria-busy',String(busy||loading));
}
function showEmpty(message, retry=false){
  form.hidden=true;empty.hidden=false;empty.replaceChildren(make('h2','',message));
  if(retry){const button=actionButton('Повторить',true);button.addEventListener('click',load);empty.append(button);}
  empty.append(actionButton('Вернуться в корзину',!retry,'/cart'),actionButton('Перейти в каталог',false,'/catalog'));
  $('[data-payment-preview]').hidden=true;
}
function itemRow(item){
  const row=make('article','checkout-item');const p=item.product;
  const photo=make('div','checkout-photo');const path=p?.cardPhotos?.[0]||p?.photos?.[0];
  if(typeof path==='string'&&(path.startsWith('/site/images/')||/^\/media\/[0-9a-f-]{36}\/thumb\.webp$/i.test(path))){const img=make('img');img.src=path;img.alt=p.photoLabels?.[0]||p.name;img.loading='lazy';photo.append(img);}else photo.textContent='Нет фото';
  const info=make('div','checkout-item-info');info.append(make('p','checkout-item-name',p?.name||'Изделие недоступно'));
  if(p){info.append(make('p','checkout-note','Арт. '+p.sku),make('p','checkout-note',[p.metal,p.fineness,p.size?'Размер '+p.size:null].filter(Boolean).join(' · ')));if(p.condition==='used')info.append(make('p','checkout-note','Бывшее в употреблении'));}
  const valid=canAdd(p);
  info.append(make('p','checkout-item-price',valid?money(p.price):shopping.row?.('cart', item.id)?.reason || 'Недоступно для оформления'));
  row.append(photo,info);return row;
}
function renderBranchOptions(){
  const select=field('branch'), previous=select.value;
  select.replaceChildren(new Option('Выберите магазин',''),...catalog.branches.map(b=>new Option(b.name,b.id)));
  if(catalog.branches.some(b=>b.id===previous))select.value=previous;
  else select.value='';
}
function renderMethod(){
  const pickup=method()==='pickup';$('[data-pickup]').hidden=!pickup;$('[data-delivery]').hidden=pickup;
  for(const el of $('[data-pickup]').querySelectorAll('input,select,textarea'))el.disabled=!pickup;
  for(const el of $('[data-delivery]').querySelectorAll('input,select,textarea'))el.disabled=pickup;
  text('[data-delivery-label]',pickup?'Самовывоз / перемещение':'Доставка');
  const branch=catalog?.branches.find(b=>b.id===field('branch').value);
  const store=storeDirectory.find(b=>b.id===branch?.id);
  text('[data-branch-address]',store?`${store.city}, ${store.name} · ${store.hours}. Наличие демонстрационное.`:'');
  text('[data-delivery-cost]',pickup?'Бесплатно':'Не рассчитано');
  const payment=field('paymentMethod');
  for(const option of payment.options)if(option.dataset.pickupOnly)option.disabled=!pickup;
  if(payment.selectedOptions[0]?.disabled)payment.value='card-online';
  if(branch&&summary){const p=pickupPlan(summary.items,branch.id);text('[data-branch-plan]',`В выбранном филиале: ${p.here} из ${summary.items.length}.`+(p.elsewhere?` Потребуется перемещение: ${p.elsewhere}. Перемещение бесплатно; возможность и сроки уточняются.`:'')+(p.unavailable?' Есть недоступные изделия.':''));}else text('[data-branch-plan]','');
}
function renderSummary(){
  summary=checkoutSummary(ids(),catalog);
  if(!catalog.demo||!catalog.ready){showEmpty('Демонстрационное оформление недоступно');updateButtons();return;}
  if(!summary.items.length){showEmpty('Ваша корзина пока пуста');updateButtons();return;}
  empty.hidden=true;form.hidden=false;$('[data-payment-preview]').hidden=false;
  for(const sel of ['[data-checkout-items]','[data-mobile-items]'])$(sel).replaceChildren(...summary.items.map(itemRow));
  for(const sel of ['[data-count]','[data-mobile-count]'])text(sel,String(summary.items.length)+' шт.');
  for(const sel of ['[data-total]','[data-subtotal]','[data-mobile-total]','[data-sticky-total]'])text(sel,money(summary.total));
  changes=priceChanges(accepted,summary);
  $('[data-price-warning]').hidden=!changes.length;
  $('[data-price-list]').replaceChildren(...changes.map(x=>make('li','',`${summary.items.find(i=>i.id===x.id)?.product?.name||x.id}: ${money(x.before)} → ${money(x.price)}`)));
  $('[data-blocked]').hidden=summary.allowed;
  text('[data-blocked]',summary.allowed?'':'Есть недоступные изделия. Вернитесь в корзину, чтобы изменить состав.');
  renderBranchOptions();renderMethod();updateButtons();
}
function renderServerCart() {
  if (!shopping.ready) {
    showStatus('Загрузка изделий…');
    return;
  }
  showStatus();
  showEmpty('Состав корзины');
  const cart = ids();
  const data = shopping.catalog('cart');
  const products = new Map((data?.products || []).map(item => [item.sku, item]));
  const list = make('div', 'checkout-items');
  for (const id of cart) {
    const row = shopping.row('cart', id);
    list.append(itemRow({ id, product: products.get(row?.key) ?? null }));
  }
  if (!cart.length) list.append(make('p', 'checkout-note', 'Ваша корзина пока пуста.'));
  empty.insertBefore(list, empty.children[1]);
  const blocked = cart.some(id => !canAdd(products.get(shopping.row('cart', id)?.key)));
  empty.insertBefore(make('p', 'checkout-note', blocked
    ? 'В корзине есть недоступные экземпляры. Оформление заказа пока недоступно.'
    : 'Оформление заказа пока недоступно.'), list.nextSibling);
}
async function load(){
  if(complete)return;
  if (!demoCatalog) {
    renderServerCart();
    return;
  }
  const token=++revision;loading=true;failed=false;showStatus('Загрузка изделий…');updateButtons();
  try{
    const data=await fetchCatalog();if(token!==revision)return;
    catalog=data;summary=checkoutSummary(ids(),catalog);
    if(!accepted)accepted=quote(summary);
    // Keep prices for retained items even if another tab changes cart membership.
    const existing=new Map(accepted.map(x=>[x.id,x]));accepted=[...existing.values()].filter(x=>ids().includes(x.id));
    for(const x of quote(summary))if(!existing.has(x.id))accepted.push(x);
    renderSummary();showStatus();
  }catch{if(token!==revision)return;failed=true;showStatus('Не удалось получить данные изделий. Корзина сохранена.');showEmpty('Не удалось загрузить изделия',true);}
  finally{if(token===revision){loading=false;updateButtons();}}
}
function values(){return {...Object.fromEntries(fields.map(id=>[id,id==='consent'?field(id).checked:field(id).value])),method:method()};}
function renderErrors(errors, focus=false){
  for(const id of fields){const el=field(id), hint=field(id+'-error');const error=errors[id];hint.textContent=error||'';if(error){el.setAttribute('aria-invalid','true');el.setAttribute('aria-describedby',hint.id);}else{el.removeAttribute('aria-invalid');el.removeAttribute('aria-describedby');}}
  if(focus){const first=fields.find(id=>errors[id]);if(first){field(first).focus();field(first).scrollIntoView({block:'center',behavior:'instant'});}}
}
function checkForm(focus=false){const errors=validateCheckout(values(),catalog?.branches||[]);renderErrors(errors,focus);return !Object.keys(errors).length;}
form.addEventListener('input',()=>{if(attempted)checkForm();});
form.addEventListener('change',event=>{if(event.target.name==='method'||event.target.id==='branch')renderMethod();if(attempted)checkForm();});
$('[data-accept-price]').addEventListener('click',()=>{accepted=quote(summary);try{saveQuote(sessionStorage,summary);}catch{}renderSummary();showStatus('Новая стоимость подтверждена.');submit.focus({preventScroll:true});});
form.addEventListener('submit',async event=>{
  event.preventDefault();if(!demoCatalog||busy||loading||failed||complete||!summary?.allowed||changes.length)return;
  attempted=true;if(!checkForm(true))return;
  const currentKey=key();const token=++revision;busy=true;updateButtons();showStatus('Проверяем актуальность изделий…');
  try{
    const fresh=await fetchCatalog();if(token!==revision||key()!==currentKey)return;
    catalog=fresh;renderSummary();
    if(!summary.allowed||changes.length){showStatus(changes.length?'Стоимость изменилась. Подтвердите её перед продолжением.':'Состав заказа недоступен.');if(changes.length)$('[data-price-warning]').scrollIntoView({block:'center'});return;}
    if(!checkForm(true)){showStatus('Проверьте данные оформления.');return;}
    complete=true;form.reset();renderErrors({});form.hidden=true;showStatus();
    $('[data-checkout-complete]').hidden=false;$('[data-checkout-complete]').focus();
    $('[data-checkout-complete]').scrollIntoView({block:'start'});
    try{sessionStorage.removeItem(QUOTE_KEY);}catch{}
  }catch{if(token!==revision)return;showStatus('Не удалось проверить актуальность изделий. Попробуйте ещё раз. Корзина сохранена.');}
  finally{if(token===revision){busy=false;updateButtons();}}
});
window.addEventListener('shopping:change',()=>{if(!demoCatalog){renderServerCart();return;}const next=key();if(next===cartKey||complete)return;cartKey=next;busy=false;load();});
function showPayment(){const [title,description]=paymentStates[field('paymentState').value];$('[data-payment-state]').replaceChildren(make('h3','',title),make('p','checkout-note',description));}
field('paymentState').addEventListener('change',showPayment);showPayment();
// Keep fixed mobile actions out of the way of the on-screen keyboard.
const bar=$('[data-mobile-bar]');bar.hidden=!demoCatalog;
function updateKeyboard(){const el=document.activeElement;const typing=form.contains(el)&&el.matches('input:not([type="radio"]):not([type="checkbox"]),textarea');const shrunk=window.visualViewport&&window.innerHeight-window.visualViewport.height>120;document.body.classList.toggle('checkout-keyboard',Boolean(typing||shrunk));}
form.addEventListener('focusin',updateKeyboard);form.addEventListener('focusout',()=>requestAnimationFrame(updateKeyboard));window.visualViewport?.addEventListener('resize',updateKeyboard);
// Do not retain contact data when a browser restores this document from history.
window.addEventListener('pagehide',()=>{form.reset();renderErrors({});});
window.addEventListener('pageshow',e=>{if(e.persisted&&!complete){attempted=false;load();}});
load();
