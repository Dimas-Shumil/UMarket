import { buyerContext, buyerRequest, signalBuyer } from './buyer-api.js';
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
let serverQuote,serverAttempt,serverContext,serverConsent,serverRecovery,serverInit=false,serverReady=false;
const OP_KEY='umarket.checkout.operation.v1', ORDER_KEY='umarket.checkout.result.v1';
const storageRead=k=>{try{return sessionStorage.getItem(k);}catch{return null;}};
const storageWrite=(k,v)=>{try{if(v)sessionStorage.setItem(k,v);else sessionStorage.removeItem(k);}catch{}};
let catalog, summary, accepted, changes=[], busy=false, loading=false, failed=false, complete=false, revision=0, cartKey=key(), attempted=false;
if (demoCatalog) { try {accepted=readQuote(sessionStorage,ids());} catch {accepted=null;} }
const submit=actionButton('Завершить демо-оформление',true);submit.type='submit';submit.disabled=true;$('[data-submit-host]').append(submit);
const mobileSubmit=actionButton('Завершить демо-оформление',true);mobileSubmit.type='submit';mobileSubmit.disabled=true;$('[data-mobile-submit]').append(mobileSubmit);
$('[data-complete-actions]').append(actionButton('Продолжить покупки',true,'/catalog'),actionButton('Вернуться в корзину',false,'/cart'));
function text(sel,value){$(sel).textContent=value;}
function showStatus(message=''){status.textContent=message;status.hidden=!message;}
function updateButtons(){
  const disabled=busy||loading||failed||complete||(!serverAttempt&&(!summary?.allowed||changes.length>0));
  for(const button of [submit,mobileSubmit]){button.disabled=disabled;button.setLabel(busy?'Проверяем изделия…':demoCatalog?'Завершить демо-оформление':serverAttempt?'Повторить безопасно':serverQuote?'Подтвердить и оформить':'Проверить заказ');}
  $('[data-accept-price]').disabled=busy||loading||failed;
  form.setAttribute('aria-busy',String(busy||loading));
}
function showEmpty(message, retry=false){
  if(!demoCatalog)bar.hidden=true;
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
  text('[data-branch-address]',!demoCatalog?(branch?`${branch.city}, ${branch.address}`:''):store?`${store.city}, ${store.name} · ${store.hours}. Наличие демонстрационное.`:'');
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
function renderServerCart(){
  if(complete||serverRecovery||serverAttempt||busy)return;
  if(!shopping.ready||!serverReady){showStatus('Загрузка изделий…');return;}
  const data=shopping.catalog('cart'), products=new Map((data?.products||[]).map(p=>[p.sku,p]));
  const items=ids().map(id=>({id,product:products.get(shopping.row('cart',id)?.key)??null}));
  if(!items.length){showEmpty('Ваша корзина пока пуста');showStatus();return;}
  const total=items.reduce((sum,i)=>sum+(canAdd(i.product)?BigInt(i.product.price):0n),0n);
  summary={items,total:total.toString(),allowed:items.length<=20&&items.every(i=>canAdd(i.product))};
  const signature=JSON.stringify(items.map(i=>[shopping.row('cart',i.id)?.id,i.product?.price??null]));
  if(serverQuote&&serverQuote.cartSignature!==signature){serverQuote=null;$('[data-price-warning]').hidden=true;showStatus('Корзина изменилась. Проверьте заказ заново.');}
  empty.hidden=true;form.hidden=false;bar.hidden=false;$('[data-payment-preview]').hidden=true;
  for(const sel of ['[data-checkout-items]','[data-mobile-items]'])$(sel).replaceChildren(...items.map(itemRow));
  for(const sel of ['[data-count]','[data-mobile-count]'])text(sel,items.length+' шт.');
  text('[data-subtotal]',money(total));
  $('[data-blocked]').hidden=summary.allowed;text('[data-blocked]',summary.allowed?'':'Есть недоступные изделия или более 20 позиций. Измените корзину.');
  renderBranchOptions();renderMethod();updateServerTotals();updateButtons();
}
function updateServerTotals(){
  if(demoCatalog||!summary)return;
  const total=serverQuote?.itemsTotalKopecks??summary.total;
  text('[data-subtotal]',money(total));
  const shown=method()==='pickup'?money(total):'Уточняется';
  for(const sel of ['[data-total]','[data-mobile-total]','[data-sticky-total]'])text(sel,shown);
}
function serverSignature(){return JSON.stringify(ids().map(id=>[shopping.row('cart',id)?.id,shopping.row('cart',id)?.product?.price??null]));}
function serverFulfillment(){return {lineIds:ids().map(id=>shopping.row('cart',id)?.id).sort(),fulfillmentMethod:method()==='pickup'?'PICKUP':'SHIPPING',...(method()==='pickup'?{pickupBranch:field('branch').value}:{deliveryMode:field('deliveryMode').value})};}
function showOrder(row){
  complete=true;serverAttempt=null;serverQuote=null;serverRecovery=false;storageWrite(OP_KEY,null);storageWrite(ORDER_KEY,row.id);try{history.replaceState(null,'','/checkout?order='+row.id);}catch{}
  form.reset();form.hidden=true;empty.hidden=true;bar.hidden=true;showStatus();
  const section=$('[data-checkout-complete]');section.hidden=false;
  const statusLabels={PENDING_CONFIRMATION:'Ожидаем подтверждения наличия',CONFIRMED:'Наличие подтверждено',PROCESSING:'Подготавливаем заказ',READY_FOR_PICKUP:'Заказ готов к получению',COMPLETED:'Заказ завершён',CANCELLED:'Заказ отменён'};
  section.querySelector('h2').textContent=statusLabels[row.status]||'Ваш заказ принят';
  section.querySelector('p').textContent=`Заказ № ${row.number}. ${row.status==='CANCELLED'?'Резервы закрыты.':row.status==='COMPLETED'?'Продажа зафиксирована.':'Онлайн-оплата пока недоступна.'} Стоимость изделий: ${money(row.itemsTotalKopecks)}.`;
  const detail=make('div','checkout-items');if(!['CANCELLED','COMPLETED'].includes(row.status))detail.append(make('p','checkout-note',(row.reserveUntil?'Резерв до: ':'Срок предварительного удержания: ')+new Date(row.reserveUntil||row.confirmationDueAt).toLocaleString('ru-RU')));if(row.pickupCode)detail.append(make('p','checkout-note','Код получения (предъявите только при выдаче): '+row.pickupCode));if(row.fulfillmentMethod==='SHIPPING')detail.append(make('p','checkout-note','Стоимость доставки будет согласована отдельно.'));for(const line of row.items){const p=make('p','checkout-note',`${line.snapshot.name} · ${line.snapshot.sku} · ${money(line.priceKopecks)}`);const photo=line.photos?.[0]?.url;if(photo&&/^\/api\/orders\/[a-f0-9-]+\/media\/[a-f0-9-]+\/thumb\.webp$/.test(photo)){const img=make('img');img.src=photo;img.alt=line.snapshot.name;img.width=64;p.prepend(img);}detail.append(p);}
  if(row.logistics){const g=row.logistics;detail.append(make('p','checkout-note',g.status==='CANCELLATION_PENDING'?'Отмена запрошена. Ожидаем безопасного завершения перемещений.':`Сборка: ${g.readyCount} из ${g.itemCount} изделий.`));if(g.overdue)detail.append(make('p','checkout-note','Уточняем сроки перемещения. Изделия остаются в резерве.'));if(g.expectedReadyAt)detail.append(make('p','checkout-note','Плановое прибытие: '+new Date(g.expectedReadyAt).toLocaleString('ru-RU')));if(g.quote){const q=g.quote;detail.append(make('p','checkout-note',`Доставка: ${money(q.deliveryKopecks)} · Всего: ${money(q.totalKopecks)} · расчёт №${q.version}`));for(const sh of q.shipments)detail.append(make('p','checkout-note',`${sh.carrierName} · ${sh.shippingMethod} · ${sh.items.length} изд. · ${money(sh.deliveryKopecks)} · ${new Date(sh.expectedDeliveryFrom).toLocaleDateString('ru-RU')}–${new Date(sh.expectedDeliveryTo).toLocaleDateString('ru-RU')}`));detail.append(make('p','checkout-note',q.accepted===true?'Условия согласованы':q.accepted===false?'Условия отклонены':'Подтвердите условия доставки.'));}if(g.readyForPayment)detail.append(make('p','checkout-note','Логистика готова. Онлайн-оплата пока недоступна.'));}
  const actions=$('[data-complete-actions]');section.querySelector('[data-order-detail]')?.remove();detail.dataset.orderDetail='true';section.insertBefore(detail,actions);
  actions.replaceChildren(actionButton('Продолжить покупки',true,'/catalog'),actionButton('Вернуться в корзину',false,'/cart'));const next=actionButton('Оформить другой заказ',false);next.addEventListener('click',()=>{storageWrite(ORDER_KEY,null);location.assign('/checkout');});actions.append(next);
  const refresh=actionButton('Обновить статус',false);refresh.addEventListener('click',async()=>{try{showOrder(await buyerRequest('orders/'+row.id));}catch(e){showStatus(e.message);}});actions.append(refresh);
  if(row.logistics?.quote?.accepted===null){const q=row.logistics.quote;for(const [accepted,label] of [[true,'Согласовать доставку'],[false,'Отказаться от условий']]){const btn=actionButton(label,accepted),operationId=crypto.randomUUID();btn.addEventListener('click',async()=>{if(!confirm(accepted?'Подтвердить стоимость и сроки доставки?':'Отказаться от текущего расчёта?'))return;btn.disabled=true;try{const ctx=await buyerContext();showOrder(await buyerRequest('orders/'+row.id+'/delivery/decision',{method:'POST',csrf:ctx.csrf,body:{operationId,quoteId:q.id,accepted}}));}catch(e){showStatus(e.message);btn.disabled=false;}});actions.append(btn);}}
  if(row.fulfillmentMethod==='SHIPPING'&&['PENDING_CONFIRMATION','CONFIRMED'].includes(row.status)&&row.logistics?.status!=='CANCELLATION_PENDING'){const d=make('details','checkout-note'),f=make('form'),controls={};d.append(make('summary','','Изменить адрес доставки'));for(const [name,title,required] of [['region','Регион',true],['city','Населённый пункт',true],['postal','Индекс',true],['street','Улица',true],['house','Дом',true],['apartment','Квартира',false],['deliveryComment','Комментарий к доставке',false]]){const l=make('label','checkout-control',title),n=make('input');n.name=name;n.value=row.deliveryAddress?.[name]??'';n.required=required;n.maxLength=name==='deliveryComment'?500:name==='apartment'?80:name==='postal'?6:150;if(name==='postal')n.pattern='[0-9]{6}';controls[name]=n;l.append(n);f.append(l);}const save=actionButton('Сохранить новый адрес',false);save.type='submit';f.append(save);let operationId=crypto.randomUUID();f.addEventListener('submit',async e=>{e.preventDefault();if(!confirm('Изменить адрес? Предыдущий расчёт доставки утратит силу.'))return;save.disabled=true;try{const ctx=await buyerContext();showOrder(await buyerRequest('orders/'+row.id+'/delivery/address-change',{method:'POST',csrf:ctx.csrf,body:{operationId,version:row.version,address:Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value.trim()]))}}));}catch(e){showStatus(e.message);save.disabled=false;}});d.append(f);detail.append(d);}
  if(row.canCancel??!['CANCELLED','COMPLETED'].includes(row.status)){const cancel=actionButton('Отменить заказ',false);let operationId=crypto.randomUUID();cancel.addEventListener('click',async()=>{if(!confirm('Отменить весь заказ?'))return;cancel.disabled=true;try{const ctx=await buyerContext();showOrder(await buyerRequest('orders/'+row.id+'/cancel',{method:'POST',csrf:ctx.csrf,body:{operationId}}));signalBuyer('shopping');await shopping.refresh();}catch(e){showStatus(e.message);cancel.disabled=false;}});actions.append(cancel);}
  section.focus();section.scrollIntoView({block:'start'});
}
function showRecovery(operation){
  serverRecovery=true;showEmpty('Проверяем результат предыдущего оформления');bar.hidden=true;showStatus('Ответ мог быть потерян. Не создавайте новый заказ, пока не проверите результат.');
  const retry=actionButton('Проверить результат',true);retry.addEventListener('click',async()=>{retry.disabled=true;try{showOrder(await buyerRequest('orders/operations/'+operation));signalBuyer('shopping');await shopping.refresh();}catch(e){showStatus(e.status===404?'Заказ пока не найден в этой сессии. Проверьте ещё раз.':e.message);retry.disabled=false;}});empty.prepend(retry);
  const reset=actionButton('Начать заново',false);reset.addEventListener('click',()=>{if(confirm('Начать заново только если предыдущий запрос точно не создал заказ?')){storageWrite(OP_KEY,null);serverRecovery=false;location.reload();}});empty.append(reset);
}
async function initServer(){
  if(serverInit)return;serverInit=true;
  try{
    serverContext=await buyerContext();
    root.querySelector('.checkout-intro').textContent='Оформление заказа с предварительным удержанием изделий. Оплата доступна только после подтверждения наличия.';
    const pending=storageRead(OP_KEY);if(pending){try{showOrder(await buyerRequest('orders/operations/'+pending));signalBuyer('shopping');await shopping.refresh();return;}catch(e){showRecovery(pending);return;}}
    const requested=new URLSearchParams(location.search).get('order');const last=/^[a-f0-9-]{36}$/i.test(requested||'')?requested:storageRead(ORDER_KEY);if(last){try{showOrder(await buyerRequest('orders/'+last));return;}catch(e){if(e.status===404){storageWrite(ORDER_KEY,null);if(requested){showEmpty('Заказ не найден или доступ истёк');return;}}else throw e;}}
    const [directory,consent]=await Promise.all([buyerRequest('branches?service=pickup'),buyerRequest('auth/consent')]);
    serverConsent=consent;catalog={branches:directory.branches};serverReady=true;
    root.querySelector('.checkout-intro').textContent='Оформление заказа с предварительным удержанием изделий. Оплата доступна только после подтверждения наличия.';
    field('lastName').required=false;field('lastName').closest('label').querySelector('.checkout-required')?.remove();
    const docs=field('consent').closest('label').parentElement.querySelector('.checkout-note:last-of-type');if(docs){docs.firstChild.textContent='Проекты документов: ';if(docs.lastChild.nodeType===3)docs.lastChild.textContent='. Окончательные условия подлежат согласованию до публичного запуска.';}
    const paymentLabel=field('paymentMethod').parentElement;paymentLabel.firstChild.textContent='Предполагаемый способ оплаты';
    const consentLabel=field('consent').nextElementSibling;consentLabel.firstChild.textContent='Принимаю согласие на обработку персональных данных для оформления заказа.';
    const details=make('details','checkout-note');details.append(make('summary','',`Текст согласия (редакция ${consent.revision})`),make('p','',consent.content));field('consent').closest('label').after(details);
    $('[data-payment-preview]').hidden=true;showStatus();renderServerCart();
  }catch(e){showStatus(e.message);showEmpty('Оформление пока недоступно',true);serverInit=false;}
}
async function submitServer(){
  if(busy||complete||serverRecovery||!serverReady||(!serverAttempt&&!summary?.allowed))return;
  attempted=true;if(!serverAttempt&&!checkForm(true))return;
  busy=true;updateButtons();showStatus('Проверяем актуальность заказа…');
  try{
    if(!serverAttempt&&!serverQuote){
      const input=serverFulfillment(),result=await buyerRequest('checkout/quote',{method:'POST',csrf:serverContext.csrf,body:input});
      if(result.consentVersionId!==serverConsent.id){field('consent').checked=false;serverReady=false;serverInit=false;showStatus('Согласие изменилось. Обновите страницу.');return;}
      if(JSON.stringify(input)!==JSON.stringify(serverFulfillment())){showStatus('Условия получения изменились. Проверьте заказ снова.');return;}
      const cartSignature=serverSignature();serverQuote={...result,cartSignature,input};
      const previous=new Map(summary.items.map(i=>[shopping.row('cart',i.id)?.id,String(i.product.price)]));
      const changed=result.items.filter(i=>previous.get(i.lineId)!==i.priceKopecks);
      if(changed.length){$('[data-price-warning]').hidden=false;$('[data-price-list]').replaceChildren(...changed.map(i=>make('li','',`${i.name}: ${money(previous.get(i.lineId)??'0')} → ${money(i.priceKopecks)}`)));}
      for(const row of summary.items){const i=result.items.find(i=>i.lineId===shopping.row('cart',row.id)?.id);if(i)row.product={...row.product,price:i.priceKopecks};}
      for(const sel of ['[data-checkout-items]','[data-mobile-items]'])$(sel).replaceChildren(...summary.items.map(itemRow));
      updateServerTotals();showStatus('Расчёт актуален. Проверьте сумму и нажмите «Подтвердить и оформить».');return;
    }
    if(!serverAttempt){
      const v=values(),methodMap={'card-online':'CARD_ONLINE',sbp:'SBP',cash:'CASH','card-pickup':'CARD_PICKUP'};
      if(JSON.stringify(serverQuote.input)!==JSON.stringify(serverFulfillment())){serverQuote=null;showStatus('Условия изменились. Проверьте заказ снова.');return;}
      const operationId=crypto.randomUUID();serverAttempt={...serverQuote.input,operationId,quote:serverQuote.quote,firstName:v.firstName,lastName:v.lastName,phone:v.phone,email:v.email,paymentMethod:methodMap[field('paymentMethod').value],comment:v.comment,consent:true,consentVersionId:serverConsent.id,...(v.method==='delivery'&&{deliveryAddress:Object.fromEntries(['region','city','postal','street','house','apartment','deliveryComment'].map(k=>[k,v[k]]))})};storageWrite(OP_KEY,operationId);
    }
    const row=await buyerRequest('orders',{method:'POST',csrf:serverContext.csrf,body:serverAttempt});showOrder(row);signalBuyer('shopping');await shopping.refresh();
  }catch(e){
    if(e.status===409||e.status===400){serverAttempt=null;serverQuote=null;storageWrite(OP_KEY,null);await shopping.refresh();showStatus(e.message+' Проверьте новый расчёт.');}
    else if(serverAttempt)showStatus('Результат не подтверждён. Повторите отправку с тем же ключом или обновите страницу для проверки результата.');
    else showStatus(e.message);
  }finally{busy=false;if(!complete){if(!serverQuote&&!serverAttempt)renderServerCart();for(const fs of form.querySelectorAll('fieldset'))fs.disabled=!!serverAttempt;field('consent').disabled=!!serverAttempt;updateButtons();}}
}
async function load(){
  if(complete)return;
  if (!demoCatalog) {
    await initServer();renderServerCart();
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
function checkForm(focus=false){const errors=validateCheckout(values(),catalog?.branches||[]);if(!demoCatalog){if(!field('lastName').value.trim())delete errors.lastName;if(errors.consent)errors.consent='Подтвердите согласие на обработку данных.';}renderErrors(errors,focus);return !Object.keys(errors).length;}
form.addEventListener('input',()=>{if(attempted)checkForm();});
form.addEventListener('change',event=>{if(!demoCatalog&&serverAttempt)return;if(event.target.name==='method'||event.target.id==='branch'){if(!demoCatalog){serverQuote=null;$('[data-price-warning]').hidden=true;}renderMethod();updateServerTotals();updateButtons();}if(attempted)checkForm();});
$('[data-accept-price]').addEventListener('click',()=>{if(!demoCatalog){$('[data-price-warning]').hidden=true;submit.focus();return;}accepted=quote(summary);try{saveQuote(sessionStorage,summary);}catch{}renderSummary();showStatus('Новая стоимость подтверждена.');submit.focus({preventScroll:true});});
form.addEventListener('submit',async event=>{
  event.preventDefault();if(!demoCatalog){await submitServer();return;}if(busy||loading||failed||complete||!summary?.allowed||changes.length)return;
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
