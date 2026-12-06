import { cartSummary, canAdd } from './shopping-state.js';

// A temporary, non-personal quote. Never a reserve or a server-side price guarantee.
export const QUOTE_KEY = 'umarket.checkout.quote.v1';
export const quote = summary => summary.items.filter(x => canAdd(x.product)).map(x => ({ id:x.id, price:x.product.price }));
export function readQuote(storage, ids) {
  try {
    const value = JSON.parse(storage.getItem(QUOTE_KEY));
    if (!Array.isArray(value) || value.length !== ids.length || new Set(value.map(x=>x.id)).size !== ids.length || !value.every(x => ids.includes(x.id) && Number.isSafeInteger(x.price) && x.price > 0)) return null;
    return value;
  } catch { return null; }
}
export function saveQuote(storage, summary) {
  try { storage.setItem(QUOTE_KEY, JSON.stringify(quote(summary))); } catch { /* optional handoff */ }
}
export function checkoutSummary(ids, data) {
  const summary=cartSummary(ids, data.products);
  return {...summary, allowed: data.demo===true && data.ready===true && summary.items.length>0 && summary.blocked===0 && Number.isSafeInteger(summary.total)};
}
export function priceChanges(previous, summary) {
  const old = new Map((previous || []).map(x => [x.id,x.price]));
  return quote(summary).filter(x=>old.has(x.id)&&old.get(x.id)!==x.price).map(x=>({...x, before:old.get(x.id)}));
}
export function pickupPlan(items, branch) {
  const here=items.filter(x=>canAdd(x.product)&&x.product.branches.includes(branch)).length;
  const elsewhere=items.filter(x=>canAdd(x.product)&&!x.product.branches.includes(branch)).length;
  return {here, elsewhere, unavailable:items.length-here-elsewhere};
}
export function validateCheckout(values, branches) {
  const errors={};
  const value = key => String(values[key] ?? '').trim();
  for(const key of ['firstName','lastName']) if(!value(key)||value(key).length>80)errors[key]='Укажите имя или фамилию (до 80 символов).';
  const phone=value('phone');
  if(!/^\+?[\d\s()-]+$/.test(phone)||phone.replace(/\D/g,'').length!==11||!(/^[78]/.test(phone.replace(/\D/g,'')))) errors.phone='Укажите российский номер из 11 цифр, начиная с +7 или 8.';
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value('email'))||value('email').length>254) errors.email='Укажите корректную электронную почту.';
  if(values.method==='pickup') {if(!branches.some(b=>b.id===values.branch))errors.branch='Выберите филиал.';}
  else if(values.method==='delivery') {
    for(const key of ['region','city','street','house'])if(!value(key)||value(key).length>150)errors[key]='Заполните поле (до 150 символов).';
    if(!/^\d{6}$/.test(value('postal')))errors.postal='Укажите индекс из 6 цифр.';
  } else errors.method='Выберите способ получения.';
  for(const key of ['comment',...(values.method==='delivery'?['deliveryComment']:[])])if(value(key).length>500)errors[key]='Не более 500 символов.';
  if(values.method==='delivery'&&value('apartment').length>80)errors.apartment='Не более 80 символов.';
  if(values.consent!==true)errors.consent='Подтвердите согласие для демонстрационного сценария.';
  return errors;
}
export const paymentStates = Object.freeze({pending:['Ожидание оплаты','Демонстрация ожидания подтверждения платежа.'],success:['Успешное тестовое состояние','Демонстрация интерфейса. Реального платежа не было.'],error:['Ошибка оплаты','Демонстрация ошибки. Корзина сохранена.'],cancel:['Оплата отменена','Демонстрация отмены. Корзина сохранена.']});
