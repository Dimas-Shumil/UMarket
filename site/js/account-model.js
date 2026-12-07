// No persistence, no real customer identifiers or server writes.
export const sections = Object.freeze([
 ['','Обзор','home'],['orders','Мои заказы','bag'],['collection','Моя ювелирная коллекция','gem'],['fittings','Мои примерки','calendar'],['favorites','Избранное','heart'],['profile','Персональные данные','user'],['addresses','Адреса доставки','pin'],['documents','Документы','file'],['notifications','Уведомления','bell'],['settings','Настройки аккаунта','settings']
]);
export const fittingStates = ['Заявка получена','Резерв подтверждён','Изделие перемещается','Готово к примерке','Примерка завершена','Примерка отменена'];
export const orderStates = ['Заказ принят','Подтверждён','Комплектуется','Готов к получению','Получен покупателем'];
export function route(path) {
 const match=/^\/account(?:\/(orders|collection|fittings|profile|addresses|documents|notifications|settings)(?:\/([a-z0-9-]+))?)?\/?$/.exec(path);
 if(!match || (match[2] && !['orders','collection'].includes(match[1])))return null;
 return {section:match[1]||'',id:match[2]||null};
}
export function demoMode(value, enabled) {return enabled && ['new','returning'].includes(value)?value:'guest';}
export function accountUrl(section='',id=null,mode='guest') {return '/account'+(section?'/'+section:'')+(id?'/'+encodeURIComponent(id):'')+(mode==='guest'?'':'?demo='+mode);}
export function snapshot(product) {
 if(!product)return null;
 const {slug,name,sku,category,metal,fineness,weight,size,stones,price}=product;
 return {slug,name,sku,category,metal,fineness,weight,size,stones,price,photos:[...(product.photos||[])],documents:[]};
}
export function createDemo(mode,data) {
 const get=slug=>snapshot(data.products.find(p=>p.slug===slug));
 const populated=mode==='returning';
 const collection=populated?['honey-ring','hoop-earrings','step-pendant','necklace'].map((slug,i)=>({id:'piece-'+(i+1),product:get(slug),date:['20.11.2026','15.11.2026','03.11.2026','18.10.2026'][i]})).filter(x=>x.product):[];
 const order=(id,slugs,method,status,date)=>({id,items:slugs.map(get).filter(Boolean),method,status,date,branch:data.branches[1]?.name||'Тестовый филиал',payment:'Не проводилась (демо)'});
 return {profile:{firstName:populated?'Анна':'',lastName:'',phone:'',email:populated?'anna@example.test':''},collection,
 orders:populated?[order('demo-001',['statement-ring','green-ring'],'pickup',2,'06.12.2026'),order('demo-002',['honey-ring'],'pickup',4,'20.11.2026'),order('demo-003',['hoop-earrings'],'delivery',4,'15.11.2026'),order('demo-004',['step-pendant'],'pickup',4,'03.11.2026'),order('demo-005',['necklace'],'delivery',4,'18.10.2026'),order('demo-006',['classic-ring'],'delivery',-1,'01.10.2026')]:[],
 fittings:populated?fittingStates.map((status,i)=>({id:'fitting-'+(i+1),status,product:get(['drop-earrings','tennis-bracelet','leaf-earrings','emerald-cut','solitaire','clover-pendant'][i]),branch:data.branches[i%data.branches.length]?.name||'Тестовый филиал',date:i===3?'10.12.2026, 15:00':null})).filter(x=>x.product):[],
 addresses:[],notifications:populated?[{id:'n1',text:'Демонстрация: изделие готово к примерке',read:false},{id:'n2',text:'Демонстрация: заказ комплектуется',read:false}]:[],preferences:{orders:true,fittings:true,news:false}};
}
export function validateProfile(v) {const errors={}; if(!v.firstName?.trim()||v.firstName.length>80)errors.firstName='Укажите имя.';if(v.lastName?.length>80)errors.lastName='Не более 80 символов.';if(v.phone&&(!/^\+?[\d\s()-]+$/.test(v.phone)||!(/^[78]\d{10}$/.test(v.phone.replace(/\D/g,'')))))errors.phone='Укажите номер из 11 цифр.';if(v.email&&!validEmail(v.email))errors.email='Укажите корректную почту.';return errors;}
export function validateAddress(v){const errors={};for(const k of ['region','city','street','house'])if(!v[k]?.trim()||v[k].length>150)errors[k]='Заполните поле (до 150 символов).';if(!/^\d{6}$/.test(v.postal||''))errors.postal='Укажите индекс из 6 цифр.';if(v.apartment?.length>80)errors.apartment='Не более 80 символов.';return errors;}
export const validEmail = value => typeof value==='string' && value.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
export function validateAuth(kind,v){const e={};if(['login','register','forgot-password','verify-contact'].includes(kind)&&!validEmail(v.email))e.email='Укажите корректную электронную почту.';if(['login','register','reset-password'].includes(kind)&&(!v.password||v.password.length>128||(kind!=='login'&&v.password.length<12)))e.password=kind==='login'?'Введите пароль (до 128 символов).':'От 12 до 128 символов.';if(['register','reset-password'].includes(kind)&&v.confirm!==v.password)e.confirm='Пароли не совпадают.';if(kind==='register'&&!v.consent)e.consent='Подтвердите согласие на обработку персональных данных.';if(kind==='verify-contact'&&!/^\d{6}$/.test(v.code||''))e.code='Введите 6 цифр.';return e;}
