// Presentation only: navigation is derived from the server-authorized links.
const paths = {
  '/admin':'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
  '/admin/orders':'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h4',
  '/admin/reservations':'M6 3h12v18l-6-4-6 4z',
  '/admin/fittings':'M4 8h16v13H4z M8 3v5 M16 3v5 M4 12h16',
  '/admin/consultations':'M4 4h16v12H9l-5 4z M8 9h8 M8 12h5',
  '/admin/finances':'M3 19h18 M6 16V9 M12 16V5 M18 16v-5',
  '/admin/sales':'M4 6h16v13H4z M4 10h16 M8 15h4',
  '/admin/products':'M12 3 21 9 12 21 3 9z M3 9h18 M8 9l4 12 4-12',
  '/admin/categories':'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  '/admin/collections':'M5 6h14v15H5z M3 3h18 M9 10h6',
  '/admin/inventory':'M3 5h18v15H3z M3 10h18 M9 14h6',
  '/admin/transfers':'M3 7h17l-4-4 M20 7l-4 4 M21 17H4l4-4 M4 17l4 4',
  '/admin/branches':'M4 21V5h16v16 M2 21h20 M8 9h2 M14 9h2 M8 13h2 M14 13h2 M10 21v-4h4v4',
  '/admin/employees':'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-2a8 8 0 0 1 16 0v2',
  '/admin/settings':'M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2 2 M16.4 16.4l2 2 M5.6 18.4l2-2 M16.4 7.6l2-2 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  menu:'M4 6h16 M4 12h16 M4 18h16',search:'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M15 15l5 5',close:'M5 5l14 14 M19 5 5 19',
};
const groups = [
  ['Рабочий кабинет', ['/admin','/admin/orders','/admin/reservations','/admin/fittings','/admin/consultations','/admin/sales','/admin/finances']],
  ['Каталог и склад', ['/admin/products','/admin/categories','/admin/collections','/admin/inventory','/admin/transfers']],
  ['Управление', ['/admin/branches','/admin/employees','/admin/settings']],
];
const make = (tag, cls, text) => {const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
function icon(key){const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.setAttribute('class','shell-icon');p.setAttribute('d',paths[key]||paths.menu);svg.append(p);return svg;}
function labelLink(original, text=original.textContent){const a=make('a','shell-nav-link');a.href=original.getAttribute('href');if(original.hasAttribute('aria-current'))a.setAttribute('aria-current','page');a.append(icon(a.getAttribute('href')),make('span','shell-link-label',text));return a;}
function control(cls,text,key){const b=make('button',cls);b.type='button';b.append(icon(key),make('span','',text));return b;}
export function initAdminShell(){
  const sidebar=document.querySelector('.workspace > .sidebar'), header=document.querySelector('.topbar'), workspace=document.querySelector('.workspace');
  if(!sidebar||!header||!workspace||typeof HTMLDialogElement==='undefined'||typeof HTMLDialogElement.prototype.showModal!=='function')return;
  const links=new Map([...sidebar.querySelectorAll('a[href]')].map(a=>[a.getAttribute('href'),a]));
  const logout=sidebar.querySelector('button');if(!links.size||!logout)return;
  const brand=header.querySelector('.brand'),identity=header.querySelector('.identity');
  const sideBrand=brand.cloneNode(true);sideBrand.classList.add('shell-brand');sideBrand.querySelector('span').textContent='Пространство управления';
  const grouped=make('div','shell-groups');
  for(const [title,keys] of groups){const group=make('div','shell-group'),heading=make('p','shell-group-title',title);group.append(heading);for(const key of keys){const a=links.get(key);if(!a)continue;const text=a.textContent;a.classList.add('shell-nav-link');a.replaceChildren(icon(key),make('span','shell-link-label',text));group.append(a);}if(group.children.length>1)grouped.append(group);}
  // Preserve any future server-authorized links too.
  for(const a of links.values())if(!grouped.contains(a))grouped.append(a);
  const profile=make('div','shell-profile'),avatar=make('span','shell-avatar','•'),profileText=make('div','shell-profile-text'),role=make('strong','','Аккаунт'),mail=make('span','');profileText.append(role,mail);profile.append(avatar,profileText);
  const foot=make('div','shell-foot');foot.append(profile,logout);sidebar.replaceChildren(sideBrand,grouped,foot);
  const crumb=make('span','shell-crumb','Рабочий кабинет / '+([...links.values()].find(a=>a.hasAttribute('aria-current'))?.querySelector('span')?.textContent||'Обзор'));
  const search=control('shell-search','Быстрый поиск','search');header.insertBefore(crumb,identity);header.insertBefore(search,identity);
  const headerAvatar=make('span','shell-avatar shell-header-avatar','•');header.append(headerAvatar);
  function syncIdentity(){const raw=identity?.textContent.trim()||'',email=identity?.querySelector('[data-admin-email]')?.textContent||raw.split(' · ')[0]||'',value=identity?.querySelector('[data-admin-role]')?.textContent||identity?.querySelector('span')?.textContent||raw.split(' · ')[1]||'';const name=({OWNER:'Владелец',MANAGER:'Управляющий',STAFF:'Сотрудник'})[value]||value||'Аккаунт';role.textContent=name;mail.textContent=email;avatar.textContent=headerAvatar.textContent=name.charAt(0);headerAvatar.title=[name,email].filter(Boolean).join(' · ');}
  if(identity){new MutationObserver(syncIdentity).observe(identity,{subtree:true,childList:true,characterData:true});syncIdentity();}
  const nav=make('nav','shell-mobile-nav');nav.setAttribute('aria-label','Быстрая навигация');
  for(const [key,text] of [['/admin','Обзор'],['/admin/orders','Заказы'],['/admin/inventory','Склад']])if(links.has(key))nav.append(labelLink(links.get(key),text));
  const menu=control('shell-menu-toggle','Меню','menu');menu.setAttribute('aria-haspopup','dialog');menu.setAttribute('aria-expanded','false');nav.append(menu);
  const modal=make('dialog','shell-menu-dialog');modal.setAttribute('aria-label','Меню');const modalHead=make('div','shell-modal-head');modalHead.append(make('p','','Меню'));const close=control('shell-close','Закрыть','close');modalHead.append(close);modal.append(modalHead);
  document.body.append(nav,modal);
  const mq=matchMedia('(max-width: 860px)');
  menu.addEventListener('click',()=>{if(!mq.matches||modal.open)return;modal.append(sidebar);modal.showModal();menu.setAttribute('aria-expanded','true');close.focus();});
  close.addEventListener('click',()=>modal.close());
  modal.addEventListener('close',()=>{workspace.prepend(sidebar);menu.setAttribute('aria-expanded','false');if(mq.matches)menu.focus();});
  mq.addEventListener('change',()=>{if(!mq.matches&&modal.open)modal.close();});
  const searchModal=make('dialog','shell-search-dialog');searchModal.setAttribute('aria-label','Поиск разделов');const searchHead=make('div','shell-modal-head');searchHead.append(make('p','','Поиск разделов'));const searchClose=control('shell-close','Закрыть','close');searchHead.append(searchClose);const input=make('input','');input.type='search';input.placeholder='Название раздела';input.setAttribute('aria-label','Название раздела');const results=make('div','shell-search-results');const empty=make('p','muted','Ничего не найдено');empty.hidden=true;searchModal.append(searchHead,input,results,empty);document.body.append(searchModal);
  for(const a of grouped.querySelectorAll('a[href]'))results.append(labelLink(a,a.querySelector('.shell-link-label')?.textContent||a.textContent));
  function filter(){const q=input.value.trim().toLocaleLowerCase('ru');for(const a of results.children)a.hidden=!a.textContent.toLocaleLowerCase('ru').includes(q);empty.hidden=[...results.children].some(a=>!a.hidden);}
  input.addEventListener('input',filter);search.addEventListener('click',()=>{input.value='';filter();searchModal.showModal();input.focus();});searchClose.addEventListener('click',()=>searchModal.close());searchModal.addEventListener('close',()=>search.focus());
  const sideIndicator=make('span','shell-selection-indicator'),mobileIndicator=make('span','shell-selection-indicator shell-selection-mobile');
  for(const indicator of [sideIndicator,mobileIndicator])indicator.setAttribute('aria-hidden','true');
  grouped.prepend(sideIndicator);nav.prepend(mobileIndicator);
  let selected=[...links.values()].find(a=>a.hasAttribute('aria-current'))?.getAttribute('href')||'/admin';
  function position(indicator,container,target,instant=false){
    if(!target||!target.getClientRects().length){indicator.hidden=true;return;}
    const c=container.getBoundingClientRect(),r=target.getBoundingClientRect();indicator.hidden=false;
    if(instant)indicator.classList.add('is-instant');
    indicator.style.transform=`translate(${r.left-c.left+container.scrollLeft}px, ${r.top-c.top+container.scrollTop}px)`;
    indicator.style.width=r.width+'px';indicator.style.height=r.height+'px';
    if(instant){indicator.getBoundingClientRect();indicator.classList.remove('is-instant');}
  }
  function reposition(instant=false){position(sideIndicator,grouped,links.get(selected),instant);position(mobileIndicator,nav,[...nav.querySelectorAll('a')].find(a=>a.getAttribute('href')===selected)||menu,instant);}
  function select(key,instant=false){selected=key;for(const a of [...grouped.querySelectorAll('a[href]'),...nav.querySelectorAll('a[href]'),...results.querySelectorAll('a[href]')]){if(a.getAttribute('href')===key)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');}crumb.textContent='Рабочий кабинет / '+(links.get(key)?.querySelector('.shell-link-label')?.textContent||'Обзор');reposition(instant);}
  function sync(sourceHeader,sourceNav){
    const src=sourceHeader.querySelector('.identity'),btn=sourceNav.querySelector('button');
    if(src&&identity){identity.replaceChildren(...[...src.childNodes].map(n=>n.cloneNode(true)));if(src.id)identity.id=src.id;else identity.removeAttribute('id');syncIdentity();}
    if(btn){logout.disabled=btn.disabled;if(btn.id)logout.id=btn.id;else logout.removeAttribute('id');logout.toggleAttribute('data-admin-logout',btn.hasAttribute('data-admin-logout'));}
    const orders=sourceNav.querySelector('a[href="/admin/orders"]');if(orders){const label=links.get('/admin/orders')?.querySelector('.shell-link-label');if(label)label.textContent=orders.textContent;}
  }
  function closeMenus(){if(modal.open)modal.close();if(searchModal.open)searchModal.close();}
  modal.addEventListener('close',()=>requestAnimationFrame(()=>reposition(true)));menu.addEventListener('click',()=>requestAnimationFrame(()=>reposition(true)));
  window.addEventListener('resize',()=>reposition(true));document.fonts?.ready.then(()=>reposition(true));
  if(typeof ResizeObserver!=='undefined'){const ro=new ResizeObserver(()=>reposition(true));ro.observe(grouped);ro.observe(nav);}
  document.body.classList.add('admin-shell-ready','admin-motion-ready');select(selected,true);
  return {authorized:[...links.keys()],logout,select,sync,closeMenus,setBusy(value){workspace.setAttribute('aria-busy',String(value));document.body.classList.toggle('admin-motion-loading',value);}};
}
