import { roleNames } from './admin.js';
import { registerPage } from './admin-navigation.js';

export function mountPage(scope) {
const {document,window,location,history,request,context,goLogin,setInterval,clearInterval,setTimeout,clearTimeout}=scope;


const byId = id => document.getElementById(id);
const form = byId('card'), fields = form.elements, editor = byId('editor'), filters = byId('filters');
const days = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
const statuses = { AT_BRANCH:'В филиале', INSPECTION:'На проверке', DRAFT:'Черновики', IN_TRANSIT:'В пути', SOLD:'Проданы', WRITTEN_OFF:'Списаны', ARCHIVED:'Архив' };
const services = { PICKUP:'Самовывоз', FITTING:'Примерка' };
const simple = ['code','name','city','address','timezone','sortOrder','description','latitude','longitude'];
let owner = false, current = null, page = 1, generation = 0, busy = false, dirty = false;
let baseline, overwrittenFields = [];
const labels = { name:'Название', code:'Внутренний код', city:'Город', address:'Адрес', timezone:'Часовой пояс',
  sortOrder:'Порядок отображения', description:'Информация для покупателей', latitude:'Широта', longitude:'Долгота',
  contacts:'Контакты', hours:'График работы', services:'Услуги' };
function changedFields(initial, values) {
  return Object.keys(values).filter(key => JSON.stringify(initial[key]) !== JSON.stringify(values[key]));
}
function element(tag, text) {
  const node = document.createElement(tag); node.textContent = text; return node;
}
function errorText(error) {
  if (error.status === 401) goLogin();
  return error.message + (error.fields?.length ? ' (' + error.fields.join(', ') + ')' : '');
}
function timeRow(h = { weekday:1, opensAt:'09:00', closesAt:'20:00' }) {
  const row = element('div',''); row.className = 'time-row';
  function add(label, input) { const wrap = element('label',label); wrap.append(input); row.append(wrap); }
  const day = element('select','');
  days.forEach((v, i) => day.add(new Option(v, String(i+1))));
  day.value = h.weekday; add('День',day);
  for (const [label, value] of [['С',h.opensAt],['До',h.closesAt]]) {
    const input = document.createElement('input'); input.type = 'time'; input.required = true; input.value = value; add(label,input);
  }
  if (owner) {
    const remove = element('button','Убрать'); remove.className = 'subtle'; remove.type = 'button';
    remove.onclick = () => { row.remove(); dirty = true; }; row.append(remove);
  }
  byId('hours').append(row);
}
async function refresh() {
  const token = ++generation;
  const query = new URLSearchParams(new FormData(filters)); query.set('page',page);
  byId('notice').textContent = 'Загрузка…';
  try {
    const data = await request('/branches?' + query);
    if (token !== generation) return;
    if (!data.branches.length && page > 1) { page--; return refresh(); }
    byId('list').replaceChildren(...data.branches.map(b => {
      const row = element('li',''), button = element('button',''); button.type = 'button'; button.className = 'branch-button';
      button.append(element('strong', b.name), element('span', b.city + ', ' + b.address),
        element('span', [b.active ? 'Активен' : 'Отключён', ...b.services.map(s => services[s])].join(' · ')));
      button.onclick = () => run(async () => open(await request('/branches/' + b.id)));
      row.append(button); return row;
    }));
    byId('notice').textContent = data.total ? '' : 'Филиалы не найдены.';
    byId('pager').hidden = data.total <= data.limit; byId('prev').disabled = page <= 1;
    byId('next').disabled = page * data.limit >= data.total; byId('position').textContent = 'Страница ' + page;
  } catch (e) { if (token === generation) byId('notice').textContent = errorText(e); }
}
function open(b) {
  current = b; dirty = false; form.reset(); byId('hours').replaceChildren();
  byId('compare').hidden = byId('current').hidden = true; byId('feedback').textContent = '';
  byId('heading').textContent = b?.name || 'Новый филиал';
  const base = b || { timezone:'Asia/Krasnoyarsk', sortOrder:0 };
  fillFields(base);
  baseline = readForm();
  overwrittenFields = [];
  byId('fields').disabled = !owner; byId('add-time').hidden = byId('save').hidden = !owner;
  byId('internal').hidden = !(owner && b);
  if (owner && b) {
    byId('stock').textContent = Object.entries(b.stock).map(([k,v]) => statuses[k] + ': ' + v).join(' · ') || 'Нет экземпляров.';
    byId('employees').textContent = b.employees.map(e => [e.firstName,e.lastName].filter(Boolean).join(' ') || e.user.email).join(', ') || 'Нет назначений.';
    byId('manage').href = '/admin/employees?branchId=' + b.id;
    byId('toggle').textContent = b.active ? 'Отключить филиал' : 'Активировать филиал';
    byId('toggle').disabled = b.active && (b.pendingStock > 0 || b.pendingTransfers > 0);
    byId('remove').hidden = b.active; byId('remove').disabled = b.hasHistory;
    byId('impact').textContent = b.active ? (b.pendingTransfers ? 'Отключение блокируют перемещения: '+b.pendingTransfers : b.pendingStock ? 'Отключение блокируют экземпляры: ' + b.pendingStock :
      'При отключении будут сняты назначения: ' + b.employees.length) :
      'После активации сотрудников нужно назначить заново.' + (b.hasHistory ? ' Удаление недоступно: сохранена история филиала.' : '');
  }
  if (!editor.open) editor.showModal();
}
function fillFields(data) {
  for (const key of simple) fields[key].value = data[key] ?? '';
  for (const [field,kind] of [['phones','phone'],['emails','email']]) {
    fields[field].value = (data.contacts || []).filter(c => c.kind === kind).map(c => c.value).join('\n');
  }
  fields.pickup.checked = data.services?.includes('PICKUP') || false;
  fields.fitting.checked = data.services?.includes('FITTING') || false;
  byId('hours').replaceChildren();
  (data.hours || []).forEach(timeRow);
}
function readForm() {
  const values = Object.fromEntries(simple.map(k => [k, fields[k].value.trim()]));
  values.sortOrder = Number(values.sortOrder); values.description ||= null;
  for (const key of ['latitude','longitude']) values[key] = values[key] ? Number(values[key]) : null;
  values.services = [fields.pickup.checked && 'PICKUP', fields.fitting.checked && 'FITTING'].filter(Boolean);
  values.contacts = [['phones','phone'],['emails','email']].flatMap(([field,kind]) =>
    fields[field].value.split('\n').map(s => s.trim()).filter(Boolean).map(value => ({ kind,value })));
  values.hours = Array.from(byId('hours').children, row => {
    const [day, start, end] = row.querySelectorAll('select,input');
    return { weekday:Number(day.value), opensAt:start.value, closesAt:end.value };
  });
  return values;
}
async function run(fn) {
  if (busy) return;
  busy = true; byId('card').inert = true; byId('internal').inert = true;
  try { await fn(); }
  catch (e) {
    byId(editor.open ? 'feedback' : 'notice').textContent = errorText(e);
    if (current && e.status === 409) byId('compare').hidden = false;
  } finally { busy = false; byId('card').inert = false; byId('internal').inert = false; }
}
form.oninput = () => { dirty = true; byId('feedback').textContent = ''; };
byId('add-time').onclick = () => { timeRow(); dirty = true; };
byId('add').onclick = () => open(null);
byId('close').onclick = () => { if (!busy && (!dirty || confirm('Закрыть без сохранения?'))) editor.close(); };
editor.oncancel = e => { if (busy || (dirty && !confirm('Закрыть без сохранения?'))) e.preventDefault(); };
form.onsubmit = e => {
  e.preventDefault();
  void run(async () => {
    const data = readForm();
    if (current) {
      const keys = changedFields(baseline, data);
      if (!keys.length) {
        dirty = false; byId('feedback').textContent = 'Все изменения уже сохранены.'; return;
      }
      const conflicts = overwrittenFields.filter(k => keys.includes(k));
      if (conflicts.length && !confirm('Заменить актуальные значения вашими? ' + conflicts.map(k => labels[k]).join(', '))) return;
      // The API validates coordinates as a pair even when only one changes.
      if (keys.includes('latitude') || keys.includes('longitude')) keys.push('latitude','longitude');
      for (const key of Object.keys(data)) if (!keys.includes(key)) delete data[key];
      data.version = current.version;
    }
    byId('feedback').textContent = 'Сохранение…';
    const saved = await request(current ? '/branches/' + current.id : '/branches', current ? 'PATCH' : 'POST', data);
    open(saved); byId('feedback').textContent = 'Сохранено.'; void refresh();
  });
};
byId('compare').onclick = () => run(async () => {
  const fresh = await request('/branches/' + current.id);
  if (confirm('Загрузить актуальную карточку вместо введённых значений? Отмена оставит ваши правки и подгрузит остальные поля.')) open(fresh);
  else {
    const draft = readForm(), previous = baseline;
    const edited = changedFields(previous, draft);
    open(fresh);
    const concurrent = changedFields(previous, baseline);
    overwrittenFields = edited.filter(k => concurrent.includes(k));
    const merged = { ...baseline };
    for (const key of edited) merged[key] = draft[key];
    fillFields(merged);
    dirty = changedFields(baseline, readForm()).length > 0;
    byId('feedback').textContent = 'Ваши правки оставлены в форме. Проверьте значения и нажмите «Сохранить».';
    const view = byId('current'); view.hidden = false;
    view.textContent = ['Актуальные значения из базы',fresh.name,fresh.code,fresh.city,fresh.address,fresh.timezone,'Порядок: ' + fresh.sortOrder,
      fresh.description, [fresh.latitude,fresh.longitude].filter(x => x != null).join(', '),
      ...fresh.contacts.map(c => c.value), ...fresh.services.map(s => services[s]),
      ...fresh.hours.map(h => days[h.weekday-1] + ' ' + h.opensAt + '–' + h.closesAt)].filter(Boolean).join('\n');
  }
});
function command(action) {
  if (dirty) { byId('feedback').textContent = 'Сначала сохраните изменения карточки.'; return; }
  const deleting = action === 'delete';
  const prompt = deleting ? 'Удалить эту точку без возможности восстановления?' : byId('toggle').textContent + '? ' + byId('impact').textContent;
  if (!confirm(prompt)) return;
  void run(async () => {
    const saved = await request('/branches/' + current.id + (deleting ? '' : '/' + action), deleting ? 'DELETE' : 'POST', { version:current.version });
    if (saved) open(saved); else editor.close();
    await refresh();
  });
}
byId('toggle').onclick = () => command(current.active ? 'disable' : 'activate');
byId('remove').onclick = () => command('delete');
filters.onsubmit = e => { e.preventDefault(); page = 1; void refresh(); };
filters.elements.status.onchange = () => { page = 1; void refresh(); };
byId('next').onclick = () => { page++; void refresh(); };
byId('prev').onclick = () => { page--; void refresh(); };
byId('logout').onclick = () => run(async () => { await request('/auth/logout','POST'); goLogin(); });
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
scope.guard=()=>({busy,dirty:editor.open&&dirty});
return run(async () => {
  if (!(await context()).authenticated) return goLogin();
  const me = await request('/me'); owner = me.role === 'OWNER';
  byId('identity').textContent = me.email + ' · ' + roleNames[me.role];
  byId('add').hidden = byId('status-filter').hidden = !owner;
  if (owner) filters.elements.status.value = 'all';
  byId('logout').disabled = false; await refresh();
});

}
registerPage(import.meta.url, mountPage);
