import { request as defaultRequest, goLogin as defaultLogin } from './admin.js';
import { money } from './catalog-model.js';

export const itemStatuses = {
  DRAFT: 'Черновик', AT_BRANCH: 'В наличии', INSPECTION: 'На проверке',
  ARCHIVED: 'Архив', IN_TRANSIT: 'В пути', SOLD: 'Продано', WRITTEN_OFF: 'Списано'
};
export const conditions = { NEW: 'Новое', USED: 'Бывшее в употреблении' };
export function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}
export function button(text, click, className = 'subtle') {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}
export function link(text, href, className) {
  const node = element('a', text, className);
  node.href = href;
  return node;
}
export function itemPath(id, productId) {
  const params = new URLSearchParams();
  if (id) params.set('item', id);
  if (productId) params.set('product', productId);
  return '/admin/inventory' + (params.size ? '?' + params : '');
}
export async function itemBranches(role, request=defaultRequest) {
  if (role !== 'OWNER') return (await request('/branches')).branches;
  const branches = [];
  for (let page = 1; ; page++) {
    const result = await request('/branches?status=all&limit=100&page=' + page);
    branches.push(...result.branches);
    if (!result.branches.length || branches.length >= result.total) return branches;
  }
}
function select(label, entries) {
  const node = element('select');
  for (const [value, text] of entries) node.add(new Option(text, value));
  return field(label, node);
}
export function field(text, control) {
  const label = element('label', text);
  label.append(control);
  return [label, control];
}

export function mountItemList(host, { scope, productId, branches, openItem, addItem }) {
  const {request,goLogin}=scope||{request:defaultRequest,goLogin:defaultLogin};
  const filters = element('div', null, 'catalog-fields inventory-filters');
  const query = element('input');
  query.type = 'search';
  query.maxLength = 200;
  query.placeholder = 'SKU или УИН';
  const [queryLabel] = field('Поиск', query);
  const [branchLabel, branch] = select('Филиал', [['', 'Все филиалы'],
    ...branches.map(entry => [entry.id, entry.name + (entry.active === false ? ' · отключён' : '')])]);
  const [conditionLabel, condition] = select('Состояние', [['', 'Все состояния'], ...Object.entries(conditions)]);
  const [statusLabel, status] = select('Статус', [['', 'Все статусы'], ...Object.entries(itemStatuses)]);
  const message = element('p', '', 'notice');
  message.setAttribute('role', 'status');
  const rows = element('div', null, 'staff-results inventory-results');
  let page = 1;
  let revision = 0;
  let disposed = false;
  const resultPage = element('span');
  const previous = button('Назад', () => { page--; void load(); });
  const next = button('Далее', () => { page++; void load(); });
  const pages = element('div', null, 'pagination');
  pages.append(previous, resultPage, next);
  const actions = element('div', null, 'catalog-actions');
  const search = button('Найти', apply, '');
  actions.append(search, button('Сбросить', () => {
    for (const control of [query, branch, condition, status]) control.value = '';
    apply();
  }));
  if (addItem) actions.append(button('Добавить экземпляр', addItem, ''));
  filters.append(queryLabel, branchLabel, conditionLabel, statusLabel);
  const incoming=element('section',null,'panel');incoming.hidden=true;
  host.replaceChildren(filters, actions, message, rows, pages,incoming);
  query.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    apply();
  });
  for (const control of [branch, condition, status]) control.addEventListener('change', apply);
  function apply() { page = 1; void load(); }

  async function load() {
    const token = ++revision;
    previous.disabled = next.disabled = true;
    message.textContent = 'Загрузка экземпляров…';
    const params = new URLSearchParams({ page: String(page) });
    for (const [key, value] of Object.entries({
      q: query.value.trim(), branchId: branch.value, condition: condition.value, status: status.value, productId
    })) if (value) params.set(key, value);
    try {
      const result = await request('/items?' + params);
      if (disposed || token !== revision) return;
      if (page > 1 && !result.rows.length) {
        page = Math.max(1, Math.ceil(result.total / result.limit));
        return load();
      }
      rows.replaceChildren();
      for (const item of result.rows) {
        const name = productId ? item.sku : item.product.name + ' · ' + item.sku;
        const path = itemPath(item.id, productId);
        const row = link('', path, 'branch-button staff-row inventory-row');
        if (openItem) row.addEventListener('click', event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openItem(item.id);
        });
        row.append(element('strong', name),
          element('span', [conditions[item.condition], item.branch?.name || 'Без филиала', item.uin && 'УИН ' + item.uin].filter(Boolean).join(' · ')),
          element('span', [itemStatuses[item.status], item.priceKopecks ? money(item.priceKopecks) : 'Без цены',
            item.transfer ? 'Перемещение' : item.reserved ? 'Зарезервирован' : item.visible ? 'На сайте' : item.available ? 'Скрыт на сайте' : null].filter(Boolean).join(' · ')));
        rows.append(row);
      }
      incoming.replaceChildren();incoming.hidden=!result.incomingTotal;
      if(result.incomingTotal){incoming.append(element('h3','Ожидаемые поступления — не в наличии ('+result.incomingTotal+')'));for(const t of result.incoming){const a=link(t.item.product.name+' · '+t.item.sku,'/admin/transfers?id='+encodeURIComponent(t.id),'branch-button');a.append(element('span',t.sourceBranch.name+' → '+t.destinationBranch.name+' · '+new Date(t.expectedArrivalAt).toLocaleString('ru-RU')));incoming.append(a);}incoming.append(link('Все перемещения','/admin/transfers'));}
      message.textContent = result.total ? '' : 'Экземпляры не найдены.';
      resultPage.textContent = 'Страница ' + page + ' · Всего ' + result.total;
      pages.hidden = result.total <= result.limit;
      previous.disabled = page === 1;
      next.disabled = page * result.limit >= result.total;
    } catch (error) {
      if (disposed || token !== revision) return;
      if (error.status === 401) return goLogin();
      message.textContent = error.message;
      rows.replaceChildren();incoming.hidden=true;
      pages.hidden = true;
    }
  }
  const ready=load();
  const destroy=()=>{disposed=true;host.replaceChildren();};
  scope?.onDispose(destroy);
  return { ready, refresh:load, destroy };
}
