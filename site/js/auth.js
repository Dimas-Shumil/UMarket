import {authRequest} from './auth-api.js';
import {validateAuth} from './account-model.js';
import {make} from './shopping-ui.js';
import {actionButton} from './button-motion.js';
const root=document.querySelector('[data-auth]'), content=root.querySelector('[data-auth-content]'), status=root.querySelector('[data-auth-status]');
const switcher=root.querySelector('[data-auth-switch]');
const entryMode=()=>location.pathname.replace(/^\/|\/$/g,'')||'login';
const titles={login:'Вход в личный кабинет',register:'Регистрация','forgot-password':'Восстановление доступа','reset-password':'Новый пароль','verify-contact':'Подтверждение электронной почты'};
const e=make, append=(parent,...nodes)=>{parent.append(...nodes.filter(Boolean));return parent;};
const p=text=>e('p','auth-muted',text);
const link=(text,href)=>{const a=e('a','text-link',text);a.href=href;return a;};
const actions=(...nodes)=>append(e('div','auth-actions'),...nodes);
const returning=new URLSearchParams(location.search).get('return')==='checkout';
let currentMode, view=0, submitting=false;
const reset = new URLSearchParams(location.hash.slice(1));
if (entryMode() === 'reset-password' && location.hash) history.replaceState(null, '', location.pathname + location.search);
const authUrl = path => path + (returning ? '?return=checkout' : '');
function complete(title,text,href,label){
  const heading=e('h1','',title);
  content.replaceChildren(heading,p(text),actions(actionButton(label,true,href)));
  if(returning)content.append(link('Вернуться к оформлению без регистрации','/checkout'));
  heading.tabIndex=-1;
  heading.focus();
}
function passwordToggle(input) {
  const button = e('button', 'auth-toggle');
  button.type = 'button';
  button.setAttribute('aria-label', 'Показать пароль');
  button.setAttribute('aria-pressed', 'false');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('auth-eye');
  for (const [shape, attrs] of [
    ['path', { d: 'M2 12s3.7-6 10-6 10 6 10 6-3.7 6-10 6-10-6-10-6Z' }],
    ['circle', { cx: 12, cy: 12, r: 2.5 }],
    ['path', { d: 'M3 3l18 18', class: 'auth-eye-slash' }],
  ]) {
    const node = document.createElementNS(svg.namespaceURI, shape);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    svg.append(node);
  }
  button.append(svg);
  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
    button.setAttribute('aria-pressed', String(show));
  });
  return button;
}

function render(kind,context,version){
  content.append(e('h1','',titles[kind]));
  const form=e('form','auth-form');
  form.noValidate=true;
  const controls={};
  function field(key,title,type,max){
    const row=e('div','auth-field');
    const label=e('label','',title);
    const input=e('input');
    input.type=type;
    input.id='auth-'+key;
    input.name=key;
    input.maxLength=max;
    input.autocomplete=key==='code'?'one-time-code':type==='email'?(kind==='login'?'username':'email'):kind==='login'?'current-password':'new-password';
    input.required=true;
    if(key==='code')input.inputMode='numeric';
    label.htmlFor=input.id;
    const error=e('small','auth-error');
    error.id=input.id+'-error';
    input.setAttribute('aria-describedby',error.id);
    const wrapper=e('div','auth-input-wrap');
    wrapper.append(input);
    if(type==='password')wrapper.append(passwordToggle(input));
    row.append(label,wrapper,error);
    form.append(row);
    controls[key]={input,error};
  }
  if(kind!=='reset-password')field('email','Электронная почта','email',254);
  if(['login','register','reset-password'].includes(kind))field('password',kind==='reset-password'?'Новый пароль':'Пароль','password',128);
  if(['register','reset-password'].includes(kind)){
    field('confirm','Повторите пароль','password',128);
    form.append(p('Пароль от 12 до 128 символов.'));
  }
  if(kind==='verify-contact'){
    field('code','Код из письма','text',6);
    form.append(p('Введите шесть цифр из письма в том же браузере, где начали регистрацию. Код действует 10 минут.'));
  }
  if(kind==='register'){
    const legal=e('div','auth-legal');
    const details=e('details','auth-muted auth-consent');
    details.append(e('summary','','Согласие на обработку данных ·\u00a0версия\u00a0'+version.revision),p(version.content));
    const label=e('label','auth-check');
    const input=e('input');
    const error=e('small','auth-error');
    input.type='checkbox';
    input.id='auth-consent';
    error.id='auth-consent-error';
    input.setAttribute('aria-describedby',error.id);
    label.append(input,e('span','','Даю согласие на обработку персональных данных.'));
    legal.append(details,label,error,link('Политика обработки персональных данных','/privacy-policy'));
    form.append(legal);
    controls.consent={input,error};
  }
  if(kind==='login')form.append(link('Забыли пароль?',authUrl('/forgot-password')));
  const submit=actionButton({login:'Войти',register:'Продолжить','forgot-password':'Запросить восстановление','reset-password':'Сохранить новый пароль','verify-contact':'Подтвердить'}[kind],true);
  submit.type='submit';
  form.append(actions(submit));
  const live=p('');
  live.setAttribute('role','status');
  form.append(live);

  async function perform(task) {
    if(submitting)return;
    submitting=true;submit.disabled=true;
    try { await task(); } catch(error) { live.textContent=error.message; }
    finally { submitting=false;submit.disabled=false; }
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
  if(kind==='login')content.append(link('Подтвердить почту',authUrl('/verify-contact')));
  else if(kind!=='register')content.append(link('Вернуться ко входу',authUrl('/login')));
  if(returning)content.append(link('Продолжить оформление без регистрации','/checkout'));
}
const modes=[...switcher.querySelectorAll('a')].map(item=>{
  const button=actionButton(item.textContent,item.pathname==='/'+entryMode(),authUrl(item.pathname));
  item.replaceWith(button);
  return button;
});

async function show(kind){
  currentMode=kind;
  const revision=++view;
  switcher.hidden=kind!=='login'&&kind!=='register';
  for(const item of modes){
    const active=item.pathname==='/'+kind;
    item.setSolid(active);
    if(active)item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  document.title=titles[kind]+' — Ювелирный Маркет';
  content.inert=true;
  content.setAttribute('aria-busy','true');
  if(!content.firstChild){
    status.textContent='Загрузка интерфейса…';
    status.hidden=false;
  }
  try{
    const [context,version]=await Promise.all([
      authRequest('context'),
      kind==='register'?authRequest('consent'):undefined,
    ]);
    if(revision!==view)return;
    status.hidden=true;
    content.replaceChildren();
    render(kind,context,version);
  }catch(error){
    if(revision!==view)return;
    content.replaceChildren();
    status.hidden=false;
    status.replaceChildren(p(error.message),returning?link('Продолжить оформление без регистрации','/checkout'):link('В каталог','/catalog'));
  }finally{
    if(revision===view){
      content.inert=false;
      content.removeAttribute('aria-busy');
    }
  }
}

switcher.addEventListener('click',event=>{
  const item=event.target.closest('a');
  if(!item||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();
  const kind=item.pathname.slice(1);
  if(submitting||kind===currentMode)return;
  history.pushState(null,'',item.href);
  void show(kind);
});
window.addEventListener('popstate',()=>{
  const kind=entryMode();
  if(kind!==currentMode)void show(kind);
});
window.addEventListener('pagehide',()=>content.querySelector('form')?.reset());
await show(entryMode());
