import { roleNames } from './admin.js';
import { registerPage } from './admin-navigation.js';
import { mediaEditor } from './admin-media.js';
import { money } from './catalog-model.js';
import { button, conditions, element, field, itemBranches, itemPath, itemStatuses, mountItemList }
  from './admin-item-list.js';

export function mountPage(scope) {
const {document,window,location,history,request,context,goLogin,setInterval,clearInterval,setTimeout,clearTimeout}=scope;


const $ = id => document.getElementById(id);
const form = $('item-form');
const controls = form.elements;
const priceForm = $('price-form');
const modelQuery = $('model-query');
const modelSelect = $('model-id');
const params = new URLSearchParams(location.search);
const productId = params.get('product');
const selectedItem = params.get('item');
const labels = {
  sku: 'Артикул', uin: 'УИН', manufacturerSku: 'Артикул производителя', condition: 'Состояние',
  metal: 'Металл', color: 'Цвет металла', fineness: 'Проба', weightGrams: 'Вес',
  sizeValue: 'Размер', sizeUnit: 'Единица размера', conditionDescription: 'Фактическое состояние',
  defects: 'Дефекты', completeness: 'Комплектность', stones: 'Вставки'
};
const stoneLabels = { kind: 'Вид вставки', quantity: 'Количество', carats: 'Караты', cut: 'Огранка',
  color: 'Цвет', clarity: 'Чистота', notes: 'Подтверждённые характеристики' };
const actionLabels = { receive: 'Подтвердить приёмку', inspect: 'На проверку', archive: 'Архивировать',
  restore: 'Вернуть на проверку', delete: 'Удалить черновик' };
const historyLabels = {
  ITEM_CREATED: 'Создан черновик', ITEM_EDIT: 'Изменены характеристики', ITEM_PRICE: 'Изменена цена',
  ITEM_RECEIVE: 'Подтверждена приёмка', ITEM_INSPECT: 'Отправлен на проверку',
  ITEM_ARCHIVE: 'Архивирован', ITEM_RESTORE: 'Возвращён на проверку',
  ITEM_MEDIA_UPDATED: 'Обновлена галерея', MEDIA_UPLOADED: 'Загружено фото',
  MEDIA_UPLOAD_CANCELLED: 'Отменена загрузка фото',
  RESERVATION_CREATED: 'Создан резерв', RESERVATION_CANCELLED: 'Резерв отменён', RESERVATION_EXPIRED: 'Срок резерва истёк', RESERVATION_EXTENDED: 'Резерв продлён',
  RESERVATION_IDENTIFIED: 'Покупатель подтверждён', RESERVATION_COMPLETED: 'Резерв завершён продажей', OFFLINE_SALE_CREATED: 'Офлайн-продажа'
};
let me, branches, list, current, draftId, baseline, priceBaseline, operation, modelTimer;
let requestRevision = 0;
let modelRevision = 0;
let historyRevision = 0;
let historyPage = 1;
let writing = false;
let galleryBusy = false;
let models = [];

const itemUrl = id => '/items/' + encodeURIComponent(id);
const notice = (text = '') => { $('editor-status').textContent = text; };
const editable = () => !current || current.commands.includes('edit');
const mainDirty = () => baseline !== undefined && JSON.stringify(formValues()) !== baseline;
const priceDirty = () => !priceForm.hidden && (priceForm.elements.rubles.value !== priceBaseline ||
  Boolean(priceForm.elements.reason.value.trim()));
const dirty = () => !$('inventory-editor').hidden &&
  (mainDirty() || priceDirty() || media.dirty() || Boolean($('item-reason').value.trim()));
const locked = () => writing || galleryBusy;

const media = mediaEditor({ scope,
  kind: 'items', getRecord: () => current, mainDirty: () => mainDirty() || priceDirty(),
  canEdit: item => item.commands.includes('media'),
  lock: state => { galleryBusy = state; updateControls(); },
  onSaved: async (reload = false) => {
    const row = await request(itemUrl(current.id));
    if (row.id !== current?.id) return;
    current = row;
    if (reload) { display(row); return; }
    showMeta();
    updateControls();
    void list.refresh();
    if ($('item-history').open) void loadHistory(true);
  }
});

function canLeave() {
  return !locked() && (!dirty() || confirm('Выйти без сохранения изменений?'));
}

function setUrl(id, edit = false) {
  const url = edit ? itemPath(id, productId) + (id ? '' : (productId ? '&' : '?') + 'new=1') : itemPath(null, productId);
  history.replaceState(null, '', url);
}

function showList() {
  requestRevision++;
  modelRevision++;
  $('inventory-editor').hidden = true;
  $('inventory-list').hidden = false;
  current = null;
  baseline = undefined;
  media.reset(null);
  setUrl(null);
  void list.refresh();
}

function optionValue(value) {
  return value == null ? '' : String(value);
}

function stoneRow(data = {}) {
  const row = element('div', null, 'panel inventory-stone');
  if (data.id) row.dataset.id = data.id;
  const inputs = element('div', null, 'catalog-fields');
  for (const [name, title] of Object.entries(stoneLabels)) {
    const control = element(name === 'notes' ? 'textarea' : 'input');
    control.dataset.stone = name;
    control.value = optionValue(data[name] ?? (name === 'quantity' ? 1 : ''));
    control.maxLength = name === 'notes' ? 1000 : 100;
    if (name === 'kind' || name === 'quantity') control.required = true;
    if (name === 'carats') control.inputMode = 'decimal';
    if (name === 'quantity') {
      control.type = 'number';
      control.min = '1';
      control.max = '10000';
    }
    inputs.append(field(title, control)[0]);
  }
  row.append(inputs, button('Убрать вставку', () => row.remove()));
  $('stone-rows').append(row);
}

function serializeStones() {
  return [...$('stone-rows').children].map(row => {
    const values = Object.fromEntries([...row.querySelectorAll('[data-stone]')].map(control =>
      [control.dataset.stone, control.value.trim() || null]));
    return { ...values, quantity: Number(values.quantity), ...(row.dataset.id && { id: row.dataset.id }) };
  });
}
function formValues() {
  const values = Object.fromEntries(Object.keys(labels).filter(name => name !== 'stones')
    .map(name => [name, controls[name].value.trim() || null]));
  if (values.fineness !== null) values.fineness = Number(values.fineness);
  values.stones = serializeStones();
  if (!current) Object.assign(values, { productId: modelSelect.value, branchId: controls.branchId.value });
  return values;
}

function categoryNote() {
  const category = current?.product.category || models.find(model => model.id === modelSelect.value)?.category;
  const notes = [];
  if (category) notes.push(category.name + '.');
  if (['rings', 'earrings', 'necklaces', 'pendants', 'bracelets', 'chains', 'brooches'].includes(category?.slug)) {
    notes.push('Для приёмки нужны металл, проба и вес.');
  }
  if (category?.slug === 'rings') notes.push('Укажите размер кольца.');
  if (category?.slug === 'diamonds') notes.push('Укажите вид, количество и караты во вставках.');
  if (controls.condition.value === 'USED') notes.push('Заполните состояние, дефекты и комплектность.');
  $('category-note').textContent = notes.join(' ');
}

function selectModels(result, selected = modelSelect.value) {
  models = result;
  modelSelect.replaceChildren(new Option('Выберите модель', ''));
  for (const model of models) {
    modelSelect.add(new Option(model.name + ' · ' + model.category.name + (model.status === 'DRAFT' ? ' · черновик' : ''), model.id));
  }
  modelSelect.value = selected;
  categoryNote();
}

async function searchModels(id) {
  const revision = ++modelRevision;
  $('model-status').textContent = 'Поиск моделей…';
  try {
    const query = id ? new URLSearchParams({ id }) : new URLSearchParams({ q: modelQuery.value.trim() });
    const data = await request('/item-products?' + query);
    if (revision !== modelRevision || current) return;
    const untouched = !mainDirty();
    selectModels(data.rows, id || modelSelect.value);
    $('model-status').textContent = data.rows.length ? '' : 'Модели не найдены.';
    if (untouched && !current) baseline = JSON.stringify(formValues());
  } catch (error) {
    if (revision === modelRevision) $('model-status').textContent = error.message;
  }
}

function showMeta() {
  if (!current) return;
  const received = current.receivedAt && new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: current.branch?.timezone || 'UTC'
  }).format(new Date(current.receivedAt));
  $('item-meta').textContent = [
    current.product.name, current.branch?.name || 'Без филиала', itemStatuses[current.status],
    current.reserved ? 'Зарезервирован' : current.visible ? 'На сайте' : 'Скрыт на сайте',
    current.priceKopecks ? money(current.priceKopecks) : 'Цена не назначена',
    received && ['Приёмка ' + received, current.receivedBy].filter(Boolean).join(', ')
  ].filter(Boolean).join(' · ');
  $('item-photo-rule').textContent = current.condition === 'USED'
    ? 'Общий вид и деталь экземпляра. При наличии дефектов добавьте фотографии дефектов.'
    : 'В каталоге индивидуальные фотографии показываются первыми. Можно использовать общую галерею модели.';
}

function updateControls() {
  const busy = locked();
  $('item-fields').disabled = busy || !editable();
  $('save-item').hidden = !editable();
  $('save-item').disabled = busy;
  $('back-to-list').disabled = busy;
  for (const key of ['sku', 'uin', 'condition']) controls[key].disabled = Boolean(current?.identityLocked);
  priceForm.querySelector('fieldset').disabled = busy;
  for (const control of $('item-actions').querySelectorAll('button,input')) control.disabled = busy;
}

function display(item) {
  current = item;
  operation = null;
  historyRevision++;
  $('inventory-list').hidden = true;
  $('inventory-editor').hidden = false;
  $('item-conflict').hidden = true;
  $('item-title').textContent = item ? item.sku : 'Приёмка экземпляра';
  $('item-meta').textContent = '';
  $('item-selection').hidden = Boolean(item);
  modelSelect.required = controls.branchId.required = !item;
  modelQuery.value = '';
  $('item-reason').value = '';
  $('stone-rows').replaceChildren();
  form.reset();
  priceForm.reset();
  for (const name of Object.keys(labels)) {
    if (name !== 'stones') controls[name].value = optionValue(item?.[name] ?? (name === 'condition' ? 'NEW' : ''));
  }
  for (const stone of item?.stones || []) stoneRow(stone);
  controls.branchId.replaceChildren(new Option('Выберите филиал', ''), ...branches
    .filter(branch => branch.active !== false).map(branch => new Option(branch.name, branch.id)));
  const active = branches.filter(branch => branch.active !== false);
  if (!item && active.length === 1) controls.branchId.value = active[0].id;
  if (!item) selectModels([]);
  draftId = item?.id || crypto.randomUUID();
  const amount = item?.priceKopecks && BigInt(item.priceKopecks);
  priceBaseline = amount ? (amount / 100n) + ',' + (amount % 100n).toString().padStart(2, '0') : '';
  priceForm.elements.rubles.value = priceBaseline;
  priceForm.hidden = !item?.commands.includes('price');
  $('item-gallery').hidden = $('item-documents').hidden = $('item-history').hidden = !item;
  $('item-history').open = false;
  $('document-list').replaceChildren(...(item?.documents.length
    ? item.documents.map(doc => element('li', doc.caption ? doc.kind + ' · ' + doc.caption : doc.kind))
    : [element('li', 'Документы не привязаны.')]));
  $('item-commands').replaceChildren();
  const actions = (item?.commands || []).filter(key => key in actionLabels);
  $('item-actions').hidden = !actions.length;
  $('reason-label').hidden = !actions.some(action => ['inspect', 'archive', 'restore'].includes(action));
  for (const action of actions) {
    $('item-commands').append(button(actionLabels[action], () => void runCommand(action), action === 'delete' ? 'danger-button' : 'subtle'));
  }
  if(item?.transfer){$('item-actions').hidden=false;const a=document.createElement('a');a.href='/admin/transfers?id='+encodeURIComponent(item.transfer.id);a.textContent='Перемещение · '+new Date(item.transfer.expectedArrivalAt).toLocaleString('ru-RU');$('item-commands').append(a);}
  if (item?.status === 'AT_BRANCH'&&!item.transfer) {
    $('item-actions').hidden = false;
    const route = document.createElement('a');
    route.href = item.reserved ? '/admin/reservations?q=' + encodeURIComponent(item.sku) : '/admin/sales?q=' + encodeURIComponent(item.sku);
    route.textContent = item.reserved ? 'Резерв экземпляра' : 'Оформить продажу';
    $('item-commands').append(route);
    if (!item.reserved) { const reserveLink = document.createElement('a'); reserveLink.href='/admin/reservations?candidate=1&q='+encodeURIComponent(item.sku); reserveLink.textContent='Создать резерв'; $('item-commands').append(reserveLink); }
  }
  baseline = JSON.stringify(formValues());
  media.reset(item);
  showMeta();
  categoryNote();
  updateControls();
  notice();
  $('item-title').focus();
  if (item) void media.load();
}

async function openItem(id) {
  if (!canLeave()) return;
  const token = ++requestRevision;
  $('inventory-status').textContent = 'Загрузка экземпляра…';
  try {
    const item = await request(itemUrl(id));
    if (token !== requestRevision) return;
    display(item);
    setUrl(id, true);
    $('inventory-status').textContent = '';
  } catch (error) {
    if (token === requestRevision) {
      if (error.status === 401) return goLogin();
      $('inventory-status').textContent = error.message;
    }
  }
}

function createDraft() {
  if (!canLeave()) return;
  requestRevision++;
  display(null);
  setUrl(null, true);
  void searchModels(productId);
}

function comparisonValue(key, value) {
  if (key === 'condition') return conditions[value] || '—';
  if (key === 'stones') return (value || []).map(stone => [stone.kind, '×' + stone.quantity, stone.carats && stone.carats + ' кар.',
    stone.cut, stone.color, stone.clarity, stone.notes].filter(Boolean).join(' ')).join('; ') || '—';
  return value ?? '—';
}

async function showConflict() {
  const id = current?.id;
  if (!id) return;
  try {
    const latest = await request(itemUrl(id));
    if (latest.version === current.version) return;
    const differences = $('item-comparison');
    differences.replaceChildren(element('dt', 'Версия записи'), element('dd', current.version + ' → ' + latest.version));
    for (const key of Object.keys(labels)) {
      if (JSON.stringify(current[key]) === JSON.stringify(latest[key])) continue;
      differences.append(element('dt', labels[key]), element('dd', comparisonValue(key, current[key]) +
        ' → ' + comparisonValue(key, latest[key])));
    }
    if (current.priceKopecks !== latest.priceKopecks) differences.append(element('dt', 'Стоимость'),
      element('dd', (current.priceKopecks ? money(current.priceKopecks) : '—') + ' → ' +
        (latest.priceKopecks ? money(latest.priceKopecks) : '—')));
    $('item-conflict').hidden = false;
  } catch (readError) {
    if (readError.status === 401) goLogin();
  }
}

async function write(path, method, data) {
  if (locked()) return;
  const signature = JSON.stringify([path, method, data]);
  if (operation?.signature !== signature) operation = { signature, id: crypto.randomUUID() };
  writing = true;
  updateControls();
  notice('Сохранение…');
  try {
    const result = await request(path, method, { ...data, operationId: operation.id });
    if (result.deleted) {
      showList();
      $('inventory-status').textContent = 'Черновик удалён.';
    } else {
      display(result);
      setUrl(result.id, true);
      notice('Сохранено.');
      void list.refresh();
    }
  } catch (error) {
    if (error.status === 401) return goLogin();
    notice(error.fields?.length ? error.message + ' ' + error.fields.map(name => labels[name] || name).join(', ') : error.message);
    if (error.status === 409) await showConflict();
  } finally {
    writing = false;
    updateControls();
  }
}

function runCommand(action) {
  if (mainDirty() || priceDirty() || media.dirty()) return notice('Сначала сохраните или отмените правки в форме, цене и галерее.');
  const data = { version: current.version };
  if (['inspect', 'archive', 'restore'].includes(action)) {
    data.reason = $('item-reason').value.trim();
    if (!data.reason) {
      $('item-reason').focus();
      return notice('Укажите причину изменения статуса.');
    }
  }
  if (action === 'delete') {
    if (confirm('Удалить ошибочный черновик? Запись об удалении сохранится в истории.')) return write(itemUrl(current.id), 'DELETE', data);
  } else return write(itemUrl(current.id) + '/' + action, 'POST', data);
}

async function loadHistory(reset = false) {
  if (!current) return;
  if (reset) {
    historyPage = 1;
    $('history-rows').replaceChildren(element('p', 'Загрузка истории…'));
  }
  $('history-more').disabled = true;
  const token = ++historyRevision;
  try {
    const data = await request(itemUrl(current.id) + '/history?page=' + historyPage);
    if (token !== historyRevision) return;
    const host = $('history-rows');
    if (reset) host.replaceChildren();
    if (!data.total) host.append(element('p', 'Нет записей в журнале.'));
    for (const event of data.rows) {
      const row = element('article', null, 'catalog-item');
      row.append(element('strong', historyLabels[event.action] || event.action),
        element('p', [new Date(event.occurredAt).toLocaleString('ru-RU'), event.employee, event.reason].filter(Boolean).join(' · ')));
      if(event.transfer){row.append(element('p','Перемещение '+event.transfer.status+' · '+event.transfer.id));const a=element('a','Карточка перемещения');a.href='/admin/transfers?id='+encodeURIComponent(event.transfer.id);row.append(a);}
      else if (event.reservation) {
        const r = event.reservation;
        const purpose = { PURCHASE: 'Покупка', FITTING: 'Примерка', PICKUP: 'Самовывоз' }[r.purpose];
        row.append(element('p', [purpose, 'До ' + new Date(r.expiresAt).toLocaleString('ru-RU'), r.id].filter(Boolean).join(' · ')));
      } else if (event.sale) { row.append(element('p', 'Продажа ' + event.sale.id + ' · ' + money(event.sale.priceKopecks))); const a = element('a', 'Карточка продажи'); a.href='/admin/sales?id='+encodeURIComponent(event.sale.id); row.append(a); } else if (event.noChange) row.append(element('p', 'Значения не менялись.'));
      else if (event.action === 'ITEM_EDIT') {
        for (const key of Object.keys(labels)) {
          if (JSON.stringify(event.before?.[key]) !== JSON.stringify(event.after?.[key])) {
            row.append(element('p', labels[key] + ' · ' + comparisonValue(key, event.before?.[key]) + ' → ' +
              comparisonValue(key, event.after?.[key])));
          }
        }
      } else if (event.action === 'ITEM_PRICE') {
        row.append(element('p', (event.before ? money(event.before) : 'Без цены') + ' → ' + money(event.after)));
      } else if (event.status) {
        row.append(element('p', [event.previousStatus, event.status].filter(Boolean).map(status => itemStatuses[status]).join(' → ')));
      }
      host.append(row);
    }
    $('history-more').hidden = historyPage * data.limit >= data.total;
  } catch (error) {
    if (token === historyRevision) $('history-rows').replaceChildren(element('p', error.message));
  } finally {
    if (token === historyRevision) $('history-more').disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (!editable() || locked()) return;
  if (priceDirty() || media.dirty()) return notice('Сначала сохраните или отмените изменения цены и фото.');
  const data = formValues();
  if (current) void write(itemUrl(current.id), 'PATCH', { ...data, version: current.version });
  else void write('/items', 'POST', { ...data, id: draftId });
});
priceForm.addEventListener('submit', event => {
  event.preventDefault();
  if (mainDirty() || media.dirty()) return notice('Сначала сохраните или отмените изменения характеристик и фото.');
  const match = /^(\d{1,14})(?:[,.](\d{1,2}))?$/.exec(priceForm.elements.rubles.value.trim());
  if (!match) return notice('Введите цену в рублях, например 25000,50.');
  const price = BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0'));
  if (price < 1n || price > BigInt(Number.MAX_SAFE_INTEGER)) return notice('Цена вне допустимого диапазона.');
  void write(itemUrl(current.id) + '/price', 'PATCH', {
    version: current.version, priceKopecks: price.toString(), reason: priceForm.elements.reason.value.trim()
  });
});
for (const control of [modelSelect, controls.condition]) control.addEventListener('change', categoryNote);
modelQuery.addEventListener('input', () => {
  clearTimeout(modelTimer);
  modelTimer = setTimeout(() => { if (!current && !$('inventory-editor').hidden) void searchModels(); }, 280);
});
modelQuery.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  clearTimeout(modelTimer);
  void searchModels();
});
$('add-stone').onclick = () => {
  if ($('stone-rows').children.length >= 50) return notice('Можно добавить до 50 строк вставок.');
  stoneRow();
};
$('no-defects').onclick = () => { controls.defects.value = 'Дефекты не обнаружены'; };
$('back-to-list').onclick = () => { if (canLeave()) showList(); };
$('reload-item').onclick = () => { if (current) void openItem(current.id); };
$('item-history').addEventListener('toggle', () => { if ($('item-history').open) void loadHistory(true); });
$('history-more').onclick = () => { historyPage++; void loadHistory(); };
$('logout').onclick = async () => {
  if (!canLeave()) return;
  try { await request('/auth/logout', 'POST'); goLogin(); }
  catch (error) { $('inventory-status').textContent = error.message; }
};
window.addEventListener('beforeunload', event => {
  if (dirty() || locked()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

async function init() {
  try {
    if (!(await context()).authenticated) return goLogin();
    me = await request('/me');
    branches = await itemBranches(me.role, request);
    $('identity').textContent = me.email + ' · ' + roleNames[me.role];
    $('logout').disabled = false;
    $('inventory-status').textContent = '';
    $('inventory-list').hidden = false;
    list = mountItemList($('inventory-list'), { scope,
      productId, branches, openItem, addItem: branches.some(branch => branch.active !== false) ? createDraft : undefined
    });
    await list.ready;
    if (selectedItem) await openItem(selectedItem);
    else if (params.get('new') === '1' && branches.some(branch => branch.active !== false)) createDraft();
  } catch (error) {
    if (error.status === 401) return goLogin();
    $('inventory-status').textContent = error.message;
  }
}
scope.guard=()=>({busy:locked()||!!media?.busy(),dirty:dirty()});
return init();

}
registerPage(import.meta.url, mountPage);
