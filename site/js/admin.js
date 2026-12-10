const find = selector => document.querySelector(selector);
const status = message => { find('[data-admin-status]').textContent = message; };
let csrf;
const roleNames = { OWNER: 'Владелец', MANAGER: 'Управляющий', STAFF: 'Сотрудник' };
async function request(path, method = 'GET', body) {
  const response = await fetch('/api/admin' + path, { method, credentials: 'same-origin', cache: 'no-store',
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf || '' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw Object.assign(new Error(payload.error?.message || 'Не удалось выполнить запрос.'), { status: response.status, fields:payload.error?.fields });
  }
  return response.status === 204 ? null : response.json();
}
async function context() {
  const result = await request('/auth/context'); csrf = result.csrf; return result;
}
const goLogin = () => location.replace('/admin/login');
function message(error) {
  if (error.status === 401) return 'Неверный email или пароль либо доступ недоступен.';
  if (error.status === 429) return 'Слишком много попыток. Попробуйте позже.';
  if (error.status === 403) return 'Сессия устарела. Повторите попытку.';
  return 'Не удалось выполнить запрос. Попробуйте ещё раз.';
}
async function login() {
  const form = find('[data-admin-login]'), submit = form.querySelector('[type=submit]');
  const password = form.elements.password, toggle = find('[data-password-toggle]');
  toggle.addEventListener('click', () => {
    const show = password.type === 'password'; password.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Скрыть' : 'Показать'; toggle.setAttribute('aria-pressed', String(show));
  });
  form.addEventListener('submit', async event => {
    event.preventDefault(); submit.disabled = true; status('');
    try {
      await context();
      await request('/auth/login', 'POST', { email: form.elements.email.value, password: password.value });
      password.value = ''; location.replace('/admin');
    } catch (error) { status(message(error)); submit.disabled = false; }
  });
  try { if ((await context()).authenticated) location.replace('/admin'); else submit.disabled = false; }
  catch { status('Не удалось подключиться. Обновите страницу.'); }
}
async function dashboard() {
  const logout = find('[data-admin-logout]'), content = find('[data-admin-content]'), list = find('[data-branches]');
  const detail = find('[data-branch-detail]');
  let revision = 0;
  function fail(error) {
    if (error.status === 401 || error.status === 403) { content.hidden = true; goLogin(); }
    else status(message(error));
  }
  async function refresh() {
    const me = await request('/me'), { branches } = await request('/branches');
    find('[data-admin-email]').textContent = me.email;
    find('[data-admin-role]').textContent = me.role;
    find('[data-role-label]').textContent = roleNames[me.role] || me.role;
    find('[data-branch-count]').textContent = String(branches.length);
    find('[data-empty]').hidden = branches.length !== 0;
    list.replaceChildren(); detail.hidden = true;
    for (const branch of branches) {
      const li = document.createElement('li'), button = document.createElement('button');
      const name = document.createElement('strong'), address = document.createElement('span');
      button.type = 'button'; button.className = 'branch-button';
      name.textContent = branch.name; address.textContent = `${branch.city}, ${branch.address}`;
      button.append(name, address); li.append(button); list.append(li);
      button.addEventListener('click', async () => {
        const current = ++revision; detail.hidden = true; status('');
        try {
          const data = await request('/branches/' + encodeURIComponent(branch.id));
          if (current !== revision) return;
          find('[data-branch-name]').textContent = data.name;
          find('[data-branch-address]').textContent = `${data.city}, ${data.address}`;
          find('[data-branch-code]').textContent = `Код: ${data.code}`; detail.hidden = false;
        } catch (error) {
          if (current !== revision) return;
          if (error.status === 404) { await refresh().catch(fail); status('Филиал больше недоступен.'); }
          else fail(error);
        }
      });
    }
    content.hidden = false; status('');
  }
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {
      if ((await context()).authenticated) await request('/auth/logout', 'POST');
      goLogin();
    } catch (error) { if (error.status === 401) goLogin(); else { status(message(error)); logout.disabled = false; } }
  });
  try {
    if (!(await context()).authenticated) return goLogin();
    logout.disabled = false; await refresh();
  } catch (error) { fail(error); }
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}
if (document.body.dataset.adminPage === 'login') void login();
else if (document.body.dataset.adminPage === 'dashboard') void dashboard();
export function uploadPhoto(path,file,operationId,progress){
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();xhr.open('POST','/api/admin'+path);xhr.timeout=210000;
    xhr.setRequestHeader('X-CSRF-Token',csrf||'');xhr.setRequestHeader('X-Upload-Id',operationId);
    xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.round(e.loaded/e.total*100));};
    xhr.onload=()=>{let body;try{body=JSON.parse(xhr.responseText);}catch{body={};}if(xhr.status>=200&&xhr.status<300)resolve(body);else reject(Object.assign(new Error(body.error?.message||'Ошибка загрузки'),{status:xhr.status}));};
    xhr.onerror=xhr.ontimeout=xhr.onabort=()=>reject(new Error('Связь прервана. Можно повторить загрузку.'));
    const body=new FormData();body.append('photo',file);xhr.send(body);
  });
}
export { request, context, goLogin, roleNames };

// A scoped count of work awaiting the current employee; no polling in hidden tabs.
const ordersNav = document.querySelector('.sidebar a[href="/admin/orders"]');
if(ordersNav && !location.pathname.startsWith('/admin/orders')){
  let checking=false;
  const refreshOrdersCount=async()=>{if(document.hidden||checking)return;checking=true;try{const {pending}=await request('/orders/summary');ordersNav.textContent='Заказы'+(pending?` (${pending})`:'');}catch{ /* navigation remains usable */ }finally{checking=false;}};
  void refreshOrdersCount();setInterval(refreshOrdersCount,20000);
}
