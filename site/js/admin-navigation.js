// Olive Motion: authorized HTML routes + isolated page factories. No iframe or HTML script execution.
import { initAdminShell } from './admin-shell.js';
const factories=new Map();
const routeModules={
 '/admin':'admin.js','/admin/branches':'admin-branches.js','/admin/employees':'admin-employees.js',
 '/admin/categories':'admin-catalog.js','/admin/collections':'admin-catalog.js','/admin/products':'admin-catalog.js',
 '/admin/inventory':'admin-inventory.js','/admin/orders':'admin-orders.js','/admin/fittings':'admin-requests.js',
 '/admin/consultations':'admin-requests.js','/admin/reservations':'admin-trade.js','/admin/sales':'admin-trade.js',
 '/admin/finances':'admin-financial.js',
 '/admin/settings':'admin-trade.js','/admin/transfers':'admin-transfers.js',
};
export function routeFor(href,base){
 const url=new URL(href,base);if(url.origin!==new URL(base).origin)return null;
 const path=url.pathname.replace(/\/$/,'')||'/';
 const section=Object.hasOwn(routeModules,path)?path:/^\/admin\/orders\/[a-f0-9-]+$/i.test(path)?'/admin/orders':/^\/admin\/products\/(?:new|[a-f0-9-]+\/edit)$/i.test(path)?'/admin/products':null;
 return section?{url,section,module:routeModules[section]}:null;
}
let started=false,current,preparing,sequence=0,index=0,ignorePop=null,shell,statusNode,api,workspace,restoringHistory=false;
const supported=()=>typeof document!=='undefined'&&document.body?.classList.contains('admin-dashboard');
export function registerPage(url,factory){
 const name=new URL(url).pathname.split('/').pop();factories.set(name,factory);
 if(supported()&&!started&&routeFor(location.href,location.href)?.module===name){started=true;queueMicrotask(()=>void start());}
}
const sameLinks=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const authorized=body=>[...body.querySelectorAll('.sidebar a[href]')].map(a=>a.getAttribute('href'));
function makeScope(body,target){
 const root=document.createElement('div');root.className='admin-motion-view';
 const main=body.querySelector('main.dashboard-content');const header=body.querySelector('.topbar'),nav=body.querySelector('.sidebar');
 if(!main||!header||!nav)throw new Error('Не удалось подготовить рабочую область.');
 root.append(main,...body.querySelectorAll(':scope > dialog'));
 const metadata=document.createElement('div');metadata.append(header,nav);
 const all=selector=>[...root.querySelectorAll(selector),...metadata.querySelectorAll(selector)];
 const listeners=[],disposers=[],intervals=new Set(),timeouts=new Set();const controller=new AbortController();
 let url=new URL(target.url),csrf='',disposed=false,active=false,writes=0,redirect=null,employee=null;
 const scopedDocument={body,querySelector:s=>all(s)[0]||null,querySelectorAll:all,getElementById:id=>all('#'+CSS.escape(id))[0]||null,
  createElement:document.createElement.bind(document),createElementNS:document.createElementNS.bind(document),createTextNode:document.createTextNode.bind(document),
  elementFromPoint:document.elementFromPoint.bind(document),get hidden(){return document.hidden;}};
 const scope={root,main,header,nav,document:scopedDocument,guard:()=>({}),get url(){return url;},get redirect(){return redirect;},get employee(){return employee;},
  get active(){return active&&!disposed;},get writing(){return writes>0;},get disposed(){return disposed;},
  onDispose:fn=>disposers.push(fn),
  window:{confirm:window.confirm.bind(window),addEventListener(type,fn){if(type==='beforeunload')listeners.push(fn); /* pageshow is managed by the persistent shell */}},
  location:{get pathname(){return url.pathname;},get search(){return url.search;},get href(){return url.href;},set href(value){this.assign(value);},assign(value){if(disposed)return;if(!active){redirect=String(value);return;}void navigate(value);},replace(value){if(disposed)return;if(!active){redirect=String(value);return;}void navigate(value,{replace:true});},reload(){if(active)window.location.reload();}},
  history:{replaceState(_state,_title,value){if(disposed)return;const next=new URL(value,url);if(!routeFor(next.href,location.href))throw new Error('Недопустимый адрес раздела.');url=next;if(active)history.replaceState({...history.state,oliveMotion:{index,scroll:window.scrollY}},'',url.href);}},
  setInterval(fn,ms){const id=window.setInterval(()=>{if(scope.active)fn();},ms);intervals.add(id);return id;},clearInterval(id){intervals.delete(id);window.clearInterval(id);},
  setTimeout(fn,ms){const id=window.setTimeout(()=>{timeouts.delete(id);if(!disposed)fn();},ms);timeouts.add(id);return id;},clearTimeout(id){timeouts.delete(id);window.clearTimeout(id);},
  async request(path,method='GET',payload){if(disposed)throw new DOMException('Раздел закрыт','AbortError');const write=method!=='GET';if(write&&!active)throw new Error('Раздел ещё не открыт.');if(write)writes++;
   try{const data=await api.request(path,method,payload,{csrf,signal:write?undefined:controller.signal});if(disposed)throw new DOMException('Раздел закрыт','AbortError');if(path==='/me')employee=data;return data;}
   finally{if(write)writes--;}
  },
  async context(){const data=await scope.request('/auth/context');csrf=data.csrf;return data;},
  async uploadPhoto(...args){if(!scope.active)throw new Error('Раздел закрыт.');writes++;try{return await api.uploadPhoto(...args,csrf);}finally{writes--;}},
  goLogin(){if(disposed)return;if(active)window.location.replace('/admin/login');else redirect='/admin/login';},
  activate(){active=true;},
  dispose(){if(disposed)return;disposed=true;active=false;controller.abort();for(const id of intervals)window.clearInterval(id);for(const id of timeouts)window.clearTimeout(id);for(const fn of disposers){try{fn();}catch{}}for(const dialog of root.querySelectorAll('dialog[open]'))dialog.close();root.remove();},
 };
 return scope;
}
function state(){try{const value=current?.guard()||{};return {busy:!!(value.busy||current?.writing),dirty:!!value.dirty};}catch{return {busy:true,dirty:false};}}
function feedback(message=''){if(!statusNode)return;statusNode.textContent=message;statusNode.hidden=!message;}
function canLeave(ask=true){const s=state();if(s.busy){feedback('Дождитесь завершения операции или повторите запрос с неизвестным результатом.');return false;}return !s.dirty||!ask||window.confirm('Покинуть раздел и потерять несохранённые изменения?');}
function setLoading(value){shell?.setBusy(value);}
function saveScroll(){if(current&&!ignorePop&&!restoringHistory)history.replaceState({...history.state,oliveMotion:{index,scroll:window.scrollY}},'');}
function jump(delta){return new Promise(resolve=>{ignorePop=resolve;history.go(delta);});}
function cancelPreparation(){sequence++;preparing?.controller.abort();preparing?.scope?.dispose();preparing=null;setLoading(false);}
function commit(next,target,{initial=false,replace=false,popIndex,scroll=0}={}){
 const previous=current;previous?.dispose();current=next;next.activate();workspace.append(next.root);
 if(initial){history.replaceState({...history.state,oliveMotion:{index,scroll:window.scrollY}},'',next.url.href);}
 else if(popIndex!==undefined){index=popIndex;history.replaceState({...history.state,oliveMotion:{index,scroll}},'',next.url.href);}
 else{if(!replace)index++;history[replace?'replaceState':'pushState']({...history.state,oliveMotion:{index,scroll:0}},'',next.url.href);}
 document.title=next.title;for(const key of ['adminPage','catalogPage','tradePage']){delete document.body.dataset[key];if(next.document.body.dataset[key])document.body.dataset[key]=next.document.body.dataset[key];}
 shell.sync(next.header,next.nav);const observer=new MutationObserver(()=>{if(next.active)shell.sync(next.header,next.nav);});observer.observe(next.header,{childList:true,subtree:true,characterData:true,attributes:true});observer.observe(next.nav,{childList:true,subtree:true,characterData:true,attributes:true});next.onDispose(()=>observer.disconnect());shell.select(target.section,initial);shell.closeMenus();feedback();setLoading(false);
 if(!initial){window.scrollTo({top:scroll,behavior:'instant'});const heading=next.main.querySelector('h1');heading?.setAttribute('tabindex','-1');heading?.focus({preventScroll:true});
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)next.main.animate([{opacity:.55,transform:'translateY(4px)'},{opacity:1,transform:'translateY(0)'}],{duration:160,easing:'ease-out'});}
}
async function prepare(body,target,title){const scope=makeScope(body,target);scope.title=title;preparing.scope=scope;const mount=factories.get(target.module);if(!mount)throw new Error('Модуль раздела не найден.');await mount(scope);return scope;}
async function navigate(href,options={}){
 const target=routeFor(href,location.href);if(!target){if(canLeave())window.location.assign(href);return false;}
 if(!current||restoringHistory)return false;if(options.popIndex===undefined&&target.url.href===location.href){cancelPreparation();shell.closeMenus();return true;}
 if(!canLeave(false))return false;
 const ticket=++sequence;preparing?.controller.abort();preparing?.scope?.dispose();const controller=new AbortController();const pending={controller,scope:null};preparing=pending;setLoading(true);feedback();
 const timeout=window.setTimeout(()=>{controller.abort();pending.scope?.dispose();},20000);
 try{
  const [response]=await Promise.all([fetch(target.url.href,{credentials:'same-origin',cache:'no-store',signal:controller.signal}),factories.has(target.module)?Promise.resolve():import('./'+target.module)]);
  if(ticket!==sequence)return false;
  if(response.redirected){if(new URL(response.url).pathname==='/admin/login'){feedback('Сессия завершилась. Войдите заново в другой вкладке.');return false;}throw new Error('Раздел перенаправлен.');}
  if(!response.ok)throw new Error(response.status===403?'Раздел недоступен вашей роли.':'Не удалось открыть раздел.');
  const html=new DOMParser().parseFromString(await response.text(),'text/html');if(ticket!==sequence)return false;
  if(!html.body.classList.contains('admin-dashboard')||!sameLinks(shell.authorized,authorized(html.body))) {feedback('Права доступа изменились. Обновите страницу для продолжения.');return false;}
  const next=await prepare(html.body,target,html.title);if(ticket!==sequence||controller.signal.aborted||next.disposed){next.dispose();if(ticket===sequence)feedback('Раздел загружается слишком долго. Повторите переход.');return false;}
  if(next.redirect||!next.employee){next.dispose();feedback('Не удалось подтвердить рабочую сессию. Обновите страницу или войдите заново.');return false;}
  if(current.employee&&(current.employee.id!==next.employee.id||current.employee.email!==next.employee.email||current.employee.role!==next.employee.role)){next.dispose();feedback('Учётная запись или роль изменилась. Обновите страницу.');return false;}
  if(!canLeave(false)){next.dispose();return false;}if(state().dirty&&!window.confirm('Покинуть раздел и потерять несохранённые изменения?')){next.dispose();return false;}
  saveScroll();if(options.delta){restoringHistory=true;try{await jump(options.delta);}finally{restoringHistory=false;}if(ticket!==sequence){next.dispose();return false;}}
  commit(next,target,options);preparing=null;return true;
 }catch(error){if(ticket===sequence)feedback(controller.signal.aborted?'Раздел загружается слишком долго. Повторите переход.':error.message||'Не удалось открыть раздел.');return false;}
 finally{clearTimeout(timeout);if(ticket===sequence){preparing?.scope?.dispose();preparing=null;setLoading(false);}}
}
async function start(){
 api=await import('./admin.js');const target=routeFor(location.href,location.href);if(!target)return;
 const source=document.body.cloneNode(true),title=document.title;workspace=document.querySelector('.workspace');const initialMain=workspace.querySelector('main.dashboard-content');
 shell=initAdminShell();if(!shell)return;statusNode=document.createElement('p');statusNode.className='admin-motion-status';statusNode.setAttribute('role','status');statusNode.hidden=true;document.body.append(statusNode);
 shell.logout.addEventListener('click',()=>{if(canLeave(false)&&current?.active){if(state().dirty&&!window.confirm('Выйти без сохранения изменений?'))return;current.nav.querySelector('button').click();}});
 index=history.state?.oliveMotion?.index||0;history.scrollRestoration='manual';history.replaceState({...history.state,oliveMotion:{index,scroll:window.scrollY}},'');
 const initial={controller:new AbortController(),scope:null};preparing=initial;setLoading(true);
 try{const next=await prepare(source,target,title);if(next.redirect){location.replace(next.redirect);return;}initialMain.remove();for(const d of document.querySelectorAll('body > dialog:not(.shell-menu-dialog):not(.shell-search-dialog)'))d.remove();commit(next,target,{initial:true});preparing=null;}
 catch(e){initial.scope?.dispose();feedback(e.message||'Не удалось загрузить раздел. Обновите страницу.');}finally{setLoading(false);}
 document.addEventListener('click',event=>{if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;const link=event.target.closest('a[href]');if(!link||link.hasAttribute('download')||link.target&&link.target!=='_self')return;const target=routeFor(link.href,location.href);if(!target||target.url.hash)return;event.preventDefault();void navigate(link.href);});
 window.addEventListener('beforeunload',event=>{const s=state();if(s.busy||s.dirty){event.preventDefault();event.returnValue='';}});
 window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
 window.addEventListener('popstate',async event=>{if(ignorePop){const done=ignorePop;ignorePop=null;done();return;}if(restoringHistory)return;cancelPreparation();const saved=event.state?.oliveMotion;if(!saved){window.location.reload();return;}const href=location.href,delta=saved.index-index;if(!delta){window.location.reload();return;}restoringHistory=true;try{await jump(-delta);}finally{restoringHistory=false;}void navigate(href,{delta,popIndex:saved.index,scroll:saved.scroll||0});});
 let countBusy=false;async function refreshOrdersCount(){const page=current;if(!page?.active||countBusy||document.hidden||routeFor(page.url.href,location.href)?.section==='/admin/orders')return;countBusy=true;try{const data=await page.request('/orders/summary');if(!page.active)return;const link=page.nav.querySelector('a[href="/admin/orders"]');if(link&&Number.isSafeInteger(data.pending)&&data.pending>=0)link.textContent='Заказы'+(data.pending?` (${data.pending})`:'');}catch{}finally{countBusy=false;}}
 window.setInterval(refreshOrdersCount,20000);
 let frame=0;window.addEventListener('scroll',()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;saveScroll();});},{passive:true});
}
