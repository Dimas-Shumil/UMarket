import {authRequest} from './auth-api.js';
import {validateAuth} from './account-model.js';
import {make} from './shopping-ui.js';
import {actionButton} from './button-motion.js';
const root=document.querySelector('[data-auth]'), content=root.querySelector('[data-auth-content]'), status=root.querySelector('[data-auth-status]');
const kind=location.pathname.replace(/^\/|\/$/g,'')||'login';
const titles={login:'Вход в личный кабинет',register:'Регистрация','forgot-password':'Восстановление доступа','reset-password':'Новый пароль','verify-contact':'Подтверждение электронной почты'};
const e=make, append=(parent,...nodes)=>{parent.append(...nodes.filter(Boolean));return parent;};
const p=text=>e('p','auth-muted',text);
const link=(text,href)=>{const a=e('a','text-link',text);a.href=href;return a;};
const action=(text,href,solid=true)=>actionButton(text,solid,href);
const actions=(...nodes)=>append(e('div','auth-actions product-actions'),...nodes);
const returning=new URLSearchParams(location.search).get('return')==='checkout';
let context, version;
const reset = new URLSearchParams(location.hash.slice(1));
if (kind === 'reset-password' && location.hash) history.replaceState(null, '', location.pathname + location.search);
const authUrl = path => path + (returning ? '?return=checkout' : '');
function complete(title,text,href,label){content.replaceChildren(e('h1','',title),p(text),actions(action(label,href)),returning?link('Вернуться к оформлению без регистрации','/checkout'):null);content.querySelector('h1').tabIndex=-1;content.querySelector('h1').focus();}
function render(){document.title=titles[kind]+' — Ювелирный Маркет';status.hidden=true;const h=e('h1','',titles[kind]);content.append(h);const form=e('form','auth-form');form.noValidate=true;form.autocomplete='off';const controls={};function field(key,title,type,max){const label=e('label','auth-field',title),input=e('input');input.type=type;input.id='auth-'+key;input.maxLength=max;input.autocomplete='off';input.required=true;if(key==='code')input.inputMode='numeric';const error=e('small','auth-error');error.id=input.id+'-error';input.setAttribute('aria-describedby',error.id);const wrapper=e('div','auth-input-wrap');wrapper.append(input);if(type==='password'){const toggle=e('button','auth-toggle','Показать');toggle.type='button';toggle.setAttribute('aria-label','Показать пароль');toggle.setAttribute('aria-pressed','false');toggle.addEventListener('click',()=>{const show=input.type==='password';input.type=show?'text':'password';toggle.textContent=show?'Скрыть':'Показать';toggle.setAttribute('aria-label',show?'Скрыть пароль':'Показать пароль');toggle.setAttribute('aria-pressed',String(show));});wrapper.append(toggle);}label.append(wrapper,error);form.append(label);controls[key]={input,error};}
if(kind!=='reset-password')field('email','Электронная почта','email',254);if(['login','register','reset-password'].includes(kind))field('password',kind==='reset-password'?'Новый пароль':'Пароль','password',128);if(['register','reset-password'].includes(kind)){field('confirm','Повторите пароль','password',128);form.append(p('Пароль от 12 до 128 символов.'));}if(kind==='verify-contact'){field('code','Код из письма','text',6);form.append(p('Введите шесть цифр из письма в том же браузере, где начали регистрацию. Код действует 10 минут.'));}if(kind==='register'){const label=e('label','auth-check'),input=e('input');input.type='checkbox';input.id='auth-consent';const error=e('small','auth-error');error.id='auth-consent-error';input.setAttribute('aria-describedby',error.id);label.append(input,document.createTextNode('Даю согласие на обработку персональных данных.'));const details=e('details','auth-muted');details.append(e('summary','','Согласие на обработку данных · версия '+version.revision),p(version.content));form.append(details,label,error,link('Политика обработки персональных данных','/privacy-policy'));controls.consent={input,error};}if(kind==='login')form.append(link('Забыли пароль?',authUrl('/forgot-password')));const submit=actionButton({login:'Войти',register:'Продолжить','forgot-password':'Запросить восстановление','reset-password':'Сохранить новый пароль','verify-contact':'Подтвердить'}[kind],true);submit.type='submit';form.append(actions(submit));const live=p('');live.setAttribute('role','status');form.append(live);let pending=false;
  async function perform(task) {
    if(pending)return;
    pending=true;submit.disabled=true;
    try { await task(); } catch(error) { live.textContent=error.message; }
    finally { pending=false;submit.disabled=false; }
  }
  if(kind==='verify-contact'){
    form.append(link('Начать регистрацию в этом браузере',authUrl('/register')));
    const resend=e('button','text-link','Отправить код повторно');resend.type='button';
    resend.addEventListener('click',()=>perform(async()=>{
      await authRequest('resend',{method:'POST',csrf:context.csrf,body:{email:controls.email.input.value.trim()}});
      live.textContent='Если адрес ожидает подтверждения и лимит позволяет, новый код придёт на почту.';
    }));form.append(resend);
  }
  form.addEventListener('submit',ev=>{
    ev.preventDefault();
    const v=Object.fromEntries(Object.entries(controls).map(([k,{input}])=>[k,input.type==='checkbox'?input.checked:k==='password'||k==='confirm'?input.value:input.value.trim()]));
    const errors=validateAuth(kind,v);
    for(const [k,{input,error}] of Object.entries(controls)){
      error.textContent=errors[k]||'';
      if(errors[k])input.setAttribute('aria-invalid','true');else input.removeAttribute('aria-invalid');
    }
    if(Object.keys(errors).length){controls[Object.keys(errors)[0]].input.focus();return;}
    perform(async()=>{
      const {confirm,...body}=v;
      if(kind==='register')body.versionId=version.id;
      if(kind==='reset-password'){body.id=reset.get('id');body.secret=reset.get('token');}
      await authRequest(kind,{method:'POST',csrf:context.csrf,body});
      form.reset();
      if(kind==='login'){location.assign(returning?'/checkout':'/account');return;}
      if(kind==='register'){location.assign(authUrl('/verify-contact'));return;}
      if(kind==='forgot-password')complete('Проверьте почту','Если адрес подтверждён, на него придёт ссылка для смены пароля.',authUrl('/login'),'Ко входу');
      else complete(kind==='reset-password'?'Пароль изменён':'Почта подтверждена','Теперь можно войти в личный кабинет.',authUrl('/login'),'Войти');
    });
  });
  content.append(form);
  if(kind==='login')content.append(actions(action('Зарегистрироваться',authUrl('/register'),false)),link('Подтвердить почту',authUrl('/verify-contact')));
  else content.append(link('Вернуться ко входу',authUrl('/login')));
  if(returning)content.append(link('Продолжить оформление без регистрации','/checkout'));
}
window.addEventListener('pagehide',()=>content.querySelector('form')?.reset());
try{
  context=await authRequest('context');
  if(kind==='register')version=await authRequest('consent');
  render();
}catch(error){status.hidden=false;status.replaceChildren(p(error.message),returning?link('Продолжить оформление без регистрации','/checkout'):link('В каталог','/catalog'));}
