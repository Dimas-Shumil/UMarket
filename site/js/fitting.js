import {initServerFitting} from './fitting-api.js';
import { demoCatalog } from './catalog-mode.js';
import {fetchCatalog,make} from './shopping-ui.js';
import {branches} from './branch-data.js';
import {actionButton} from './button-motion.js';
export function selectedValue(value,items,key='id') { return items.some(item=>item[key]===value)?value:''; }
export function validateFitting({product,branch,name,phone,consent},products) {
  return Boolean(selectedValue(product,products,'slug')&&selectedValue(branch,branches)&&typeof name==='string'&&name.trim().length>0&&name.length<=80&&typeof phone==='string'&&/^\+?[\d\s()-]+$/.test(phone)&&/^[78]\d{10}$/.test(phone.replace(/\D/g,''))&&consent===true);
}
export async function initFitting(){
  const host=document.querySelector('[data-fitting-form]'); if(!host)return;
  const status=document.querySelector('[data-fitting-status]');
  if (!demoCatalog) {
    return initServerFitting(host,status);
  }
  try {
    const demoNote=host.parentElement.querySelector('.info-notice');if(demoNote)demoNote.textContent='Демонстрация: не вводите реальные данные. Заявка не отправляется.';
    const data=await fetchCatalog();
    if(data.demo!==true||data.ready!==true||!data.products.length){status.textContent='Демонстрационная запись сейчас недоступна.';return;}
    const query=new URLSearchParams(location.search), form=make('form','info-form');form.autocomplete='off';
    const select=(title,items,key,label,initial)=>{const wrapper=make('label','',title),control=make('select');control.required=true;const first=make('option','','Выберите');first.value='';control.append(first);for(const item of items){const option=make('option','',item[label]+(key==='slug'&&item.sku?' · '+item.sku:''));option.value=item[key];control.append(option);}control.value=selectedValue(initial,items,key);wrapper.append(control);return [wrapper,control];};
    const field=(title,type,max,placeholder)=>{const wrapper=make('label','',title),control=make('input');control.type=type;control.maxLength=max;control.required=true;control.placeholder=placeholder;control.autocomplete='off';wrapper.append(control);return [wrapper,control];};
    const [productField,product]=select('Украшение',data.products,'slug','name',query.get('product'));
    const [branchField,branch]=select('Магазин',branches,'id','name',query.get('branch'));
    const [nameField,name]=field('Тестовое имя','text',80,'Например, Анна');const [phoneField,phone]=field('Тестовый телефон','tel',24,'+7 (900) 000-00-00');
    const grid=make('div','info-form-grid');grid.append(productField,branchField,nameField,phoneField);
    const note=make('label','','Комментарий (необязательно)');const comment=make('textarea');comment.rows=3;comment.maxLength=500;note.append(comment);
    const check=make('label','info-check'),consent=make('input');consent.type='checkbox';consent.required=true;check.append(consent,document.createTextNode('Понимаю, что это демонстрация. Не ввожу реальные данные.'));
    const doc=make('a','text-link','Проект согласия на обработку данных');doc.href='/personal-data-consent';
    const submit=actionButton('Проверить запись (демо)',true);submit.type='submit';const live=make('p');live.setAttribute('role','status');
    form.append(grid,note,check,doc,submit,live);host.append(form);status.hidden=true;
    form.addEventListener('submit',event=>{event.preventDefault();if(!validateFitting({product:product.value,branch:branch.value,name:name.value,phone:phone.value,consent:consent.checked},data.products)){live.textContent='Проверьте изделие, магазин и тестовые контактные данные.';return;}form.reset();live.textContent='Демонстрационная проверка завершена. Заявка не отправлена, резерв не создан. Время примерки не назначено.';});
    window.addEventListener('pagehide',()=>{form.reset();live.textContent='';});
  }catch{status.textContent='Не удалось загрузить демонстрацию. Обновите страницу или вернитесь в каталог.';}
}
