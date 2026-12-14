import { roleNames } from './admin.js';
import { registerPage } from './admin-navigation.js';

export function mountPage(scope) {
const {document,window,location,history,request,context,goLogin,setInterval,clearInterval,setTimeout,clearTimeout}=scope;

const find = s => document.querySelector(s);
const editor = find('[data-editor]'), profile = find('[data-profile-form]'), branchForm = find('[data-branches-form]'), confirmForm = find('[data-confirm-form]');
const filters = find('[data-filters]'), list = find('[data-employees]'), notice = find('[data-admin-status]'), editorNotice = find('[data-editor-status]');
const labels = { ACTIVE: 'Активен', PENDING: 'Ожидает активации', DISABLED: 'Отключён' };
const actions = {
  delete: ['Удалить сотрудника', 'Сотрудник исчезнет из списка, рабочие сессии, назначения и служебные ссылки будут отозваны. Неактивированная учётная запись без связанных данных удаляется полностью; остальные сохраняются в архиве без возможности активации и повторного использования email для нового сотрудника. Покупательский профиль не затрагивается. Действие необратимо через админку.'],
  invite: ['Отправить приглашение повторно', 'Предыдущая ссылка станет недействительной. Новая ссылка действует 24 часа.'],
  'reset-password': ['Отправить ссылку восстановления', 'Сотрудник получит одноразовую ссылку. После установки нового пароля все его сессии будут отозваны.'],
  'revoke-sessions': ['Завершить рабочие сессии', 'Все текущие административные сессии сотрудника будут отозваны.'],
  disable: ['Отключить сотрудника', 'Вход в рабочий кабинет будет запрещён, рабочие сессии и служебные ссылки отозваны.'],
  activate: ['Активировать сотрудника', 'Ранее отозванные сессии не восстановятся. Если пароль ещё не установлен, отправьте новое приглашение.'],
};
let me, branches = [], employee = null, page = 1, revision = 0, selectedAction = null, busy = false, profileDirty = false, branchesDirty = false;
const showName = e => [e.firstName, e.lastName].filter(Boolean).join(' ') || e.email;
const path = () => '/employees/' + encodeURIComponent(employee.id);
function errorMessage(error) {
  return ({400: 'Проверьте заполнение полей и назначения филиалов.', 401: 'Сессия завершена. Войдите снова.', 403: 'Недостаточно прав, неверный пароль или устаревшая сессия.', 404: 'Сотрудник больше недоступен.', 409: 'Операция недоступна: email занят, состояние изменилось или действует защита владельца.', 429: 'Слишком много попыток. Для повторного приглашения подождите не менее минуты.'})[error.status] || 'Не удалось выполнить запрос. Повторите попытку.';
}
function fail(error, target = notice) { if (error.status === 401) goLogin(); else target.textContent = errorMessage(error); }
function fieldPassword(form, wrapper, required) {
  const field = form.elements.currentPassword;
  field.value = ''; field.disabled = !required; field.required = required; find(wrapper).hidden = !required;
}
function options(container, available, selected) {
  container.replaceChildren();
  for (const branch of available) {
    const label = document.createElement('label'), check = document.createElement('input');
    check.type = 'checkbox'; check.name = 'branchIds'; check.value = branch.id;
    check.checked = selected.includes(branch.id); check.disabled = !branch.active;
    label.append(check, document.createTextNode(branch.name + (branch.active ? '' : ' (неактивен, будет снят при сохранении)'))); container.append(label);
  }
}
function selectedBranches(form) { return [...form.querySelectorAll('input[name=branchIds]:checked:not(:disabled)')].map(el => el.value); }
function updateRole() {
  const owner = profile.elements.role.value === 'OWNER';
  find('[data-create-branches]').hidden = Boolean(employee) || owner;
  find('[data-role-note]').hidden = !owner;
  fieldPassword(profile, '[data-profile-password]', employee ? employee.role !== profile.elements.role.value && (owner || employee.role === 'OWNER') : owner);
}
function resetAction() {
  selectedAction = null; confirmForm.hidden = true;
  fieldPassword(confirmForm, '[data-confirm-password]', false);
  find('[data-access]').hidden = !employee;
}
function fillEditor(e) {
  employee = e; profile.reset(); profileDirty = false; branchesDirty = false; branchForm.reset(); resetAction();
  find('[data-editor-title]').textContent = e ? showName(e) : 'Добавить сотрудника';
  find('[data-employee-state]').textContent = e ? labels[e.status] : 'После сохранения сотруднику будет отправлено приглашение на почту.';
  profile.elements.firstName.value = e?.firstName || ''; profile.elements.lastName.value = e?.lastName || '';
  profile.elements.email.value = e?.email || ''; profile.elements.email.readOnly = Boolean(e);
  profile.elements.role.value = e?.role || 'STAFF';
  if (e?.email === me.email && e.role === 'OWNER') profile.elements.role.disabled = true; else profile.elements.role.disabled = false;
  find('[data-save-profile]').textContent = e ? 'Сохранить профиль и роль' : 'Создать и отправить приглашение';
  options(find('[data-branch-options]'), branches, []); find('[data-no-branches]').hidden = branches.length > 0;
  const available = [...branches, ...(e?.branches || []).filter(b => !branches.some(a => a.id === b.id))];
  options(find('[data-edit-branch-options]'), available, (e?.branches || []).map(b => b.id));
  branchForm.hidden = !e || e.role === 'OWNER';
  find('[data-branch-note]').textContent = branches.length ? 'Без назначений сотрудник не имеет доступа к операциям филиалов.' : 'Нет активных филиалов.';
  find('[data-access]').hidden = !e;
  if (e) {
    find('[data-access-note]').textContent = e.accountStatus === 'DISABLED' ? 'Общая учётная запись отключена. Активация рабочего доступа недоступна.' : '';
    for (const button of document.querySelectorAll('[data-action]')) {
      const a = button.dataset.action;
      button.hidden = !({ invite: e.status === 'PENDING', 'reset-password': e.status === 'ACTIVE', 'revoke-sessions': e.status === 'ACTIVE', disable: e.status !== 'DISABLED' && e.email !== me.email, activate: e.status === 'DISABLED' && e.accountStatus !== 'DISABLED', delete: e.email !== me.email })[a];
    }
  }
  updateRole();
}
function setBusy(value) {
  busy = value; editor.setAttribute('aria-busy', String(value));
  // Preserve field-specific disabled states rather than globally re-enabling controls.
  for (const button of editor.querySelectorAll('button')) button.disabled = value;
  for (const form of [profile, branchForm, confirmForm]) form.inert = value;
}
async function refresh() {
  const current = ++revision, params = new URLSearchParams();
  for (const [key, value] of new FormData(filters)) if (value) params.set(key, value);
  params.set('page', String(page)); params.set('limit', '20');
  find('[data-results]').setAttribute('aria-busy', 'true'); notice.textContent = 'Загрузка…';
  try {
    const data = await request('/employees?' + params);
    if (revision !== current) return;
    if (page > 1 && data.employees.length === 0) { page = Math.max(1, Math.ceil(data.total / data.limit)); return refresh(); }
    for (const [key, value] of Object.entries(data.metrics)) find(`[data-metric="${key}"]`).textContent = value;
    list.replaceChildren(); find('[data-empty]').hidden = data.employees.length !== 0;
    for (const e of data.employees) {
      const li = document.createElement('li'), button = document.createElement('button'), main = document.createElement('strong'), sub = document.createElement('span'), status = document.createElement('span');
      button.type = 'button'; button.className = 'branch-button staff-row'; main.textContent = showName(e);
      sub.textContent = `${e.email} · ${roleNames[e.role]} · ${e.role === 'OWNER' ? 'Все активные филиалы' : e.branches.map(b => b.name + (b.active ? '' : ' (неактивен)')).join(', ') || 'Нет назначений'}`;
      status.className = 'staff-status status-' + e.status.toLowerCase(); status.textContent = labels[e.status];
      button.append(main, sub, status); li.append(button); list.append(li);
      button.addEventListener('click', async () => {
        button.disabled = true; notice.textContent = 'Загрузка карточки…';
        try { const data = await request('/employees/' + encodeURIComponent(e.id)); if (!editor.open) { fillEditor(data); editorNotice.textContent = ''; editor.showModal(); } notice.textContent = ''; }
        catch (error) { fail(error); } finally { button.disabled = false; }
      });
    }
    find('[data-pagination]').hidden = data.total <= data.limit;
    find('[data-page]').textContent = `Страница ${page} из ${Math.max(1, Math.ceil(data.total / data.limit))} · ${data.total} записей`;
    find('[data-prev]').disabled = page <= 1; find('[data-next]').disabled = page * data.limit >= data.total;
    notice.textContent = '';
  } catch (error) { if (current === revision) fail(error); }
  finally { if (current === revision) find('[data-results]').setAttribute('aria-busy', 'false'); }
}
async function mutate(fn, success, close = false) {
  if (busy) return; setBusy(true); editorNotice.textContent = 'Сохранение…';
  try { const e = await fn(); fillEditor(e); if (close) { editor.close(); } else editorNotice.textContent = success; await refresh(); }
  catch (error) { fail(error, editorNotice); }
  finally { profile.elements.currentPassword.value = ''; confirmForm.elements.currentPassword.value = ''; setBusy(false); }
}
async function removeEmployee(data) {
  if (busy || !employee) return;
  setBusy(true); editorNotice.textContent = 'Удаление…';
  try {
    const result = await request(path(), 'DELETE', data);
    editor.close(); await refresh();
    if (!notice.textContent) notice.textContent = result.mode === 'ARCHIVED' ? 'Сотрудник удалён из списка. История сохранена.' : 'Сотрудник удалён. Email можно использовать повторно.';
  } catch (error) { fail(error, editorNotice); }
  finally { confirmForm.elements.currentPassword.value = ''; setBusy(false); }
}
profile.addEventListener('input', event => { if (event.target.name !== 'currentPassword') profileDirty = true; });
branchForm.addEventListener('change', () => { branchesDirty = true; });
profile.elements.role.addEventListener('change', updateRole);
profile.addEventListener('submit', event => {
  event.preventDefault(); const data = { firstName: profile.elements.firstName.value.trim(), lastName: profile.elements.lastName.value.trim(), role: profile.elements.role.value };
  if (!profile.elements.currentPassword.disabled) data.currentPassword = profile.elements.currentPassword.value;
  if (branchesDirty) { editorNotice.textContent = 'Сначала сохраните назначения филиалов.'; return; }
  if (employee && employee.role !== data.role && !window.confirm('Изменение роли завершит рабочие сессии сотрудника. Продолжить?')) { profile.elements.currentPassword.value = ''; return; }
  if (!employee) { data.email = profile.elements.email.value; data.branchIds = data.role === 'OWNER' ? [] : selectedBranches(profile); }
  void mutate(() => request(employee ? path() : '/employees', employee ? 'PATCH' : 'POST', data), employee ? 'Профиль сохранён.' : 'Сотрудник создан. Приглашение поставлено в очередь отправки.');
});
branchForm.addEventListener('submit', event => {
  event.preventDefault(); if (!employee) return;
  if (profileDirty && !window.confirm('Несохранённые изменения профиля будут сброшены. Продолжить?')) return;
  if (!window.confirm('Изменить назначения? Отозванные филиалы станут недоступны сразу.')) return;
  void mutate(() => request(path() + '/branches', 'PUT', { branchIds: selectedBranches(branchForm) }), 'Назначения сохранены.');
});
for (const button of document.querySelectorAll('[data-action]')) button.addEventListener('click', () => {
  if (profileDirty || branchesDirty) { editorNotice.textContent = 'Сначала сохраните изменения профиля и назначений.'; return; }
  selectedAction = button.dataset.action; find('[data-confirm-title]').textContent = actions[selectedAction][0];
  find('[data-confirm-description]').textContent = actions[selectedAction][1];
  fieldPassword(confirmForm, '[data-confirm-password]', employee.role === 'OWNER');
  const submit = find('[data-confirm-submit]');
  submit.textContent = selectedAction === 'delete' ? 'Удалить сотрудника' : 'Подтвердить';
  submit.classList.toggle('danger-button', selectedAction === 'delete');
  confirmForm.hidden = false; find('[data-access]').hidden = true; find('[data-cancel-action]').focus();
});
confirmForm.addEventListener('submit', event => {
  event.preventDefault(); const action = selectedAction; if (!action) return;
  const data = confirmForm.elements.currentPassword.disabled ? {} : { currentPassword: confirmForm.elements.currentPassword.value };
  if (action === 'delete') {
    void removeEmployee(data); return;
  }
  void mutate(() => request(path() + '/' + action, 'POST', data), ['invite','reset-password'].includes(action) ? 'Письмо поставлено в очередь отправки.' : 'Действие выполнено.', employee.email === me.email && action === 'revoke-sessions');
});
find('[data-cancel-action]').addEventListener('click', resetAction);
find('[data-close]').addEventListener('click', () => { if (!busy && (!(profileDirty || branchesDirty) || window.confirm('Закрыть без сохранения изменений?'))) editor.close(); });
editor.addEventListener('cancel', event => { if (busy || ((profileDirty || branchesDirty) && !window.confirm('Закрыть без сохранения изменений?'))) event.preventDefault(); });
editor.addEventListener('close', () => { profile.reset(); confirmForm.reset(); employee = null; });
find('[data-create]').addEventListener('click', () => { fillEditor(null); editorNotice.textContent = ''; editor.showModal(); });
filters.addEventListener('submit', event => { event.preventDefault(); page = 1; void refresh(); });
filters.addEventListener('reset', () => { page = 1; queueMicrotask(() => void refresh()); });
filters.addEventListener('change', event => { if (event.target.tagName === 'SELECT') { page = 1; void refresh(); } });
let searchTimer; filters.elements.q.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { page = 1; void refresh(); }, 300); });
find('[data-prev]').addEventListener('click', () => { if (page > 1) { page--; void refresh(); } });
find('[data-next]').addEventListener('click', () => { page++; void refresh(); });
find('[data-admin-logout]').addEventListener('click', async () => { try { await request('/auth/logout', 'POST'); goLogin(); } catch (error) { fail(error); } });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
async function init() {
  try {
    if (!(await context()).authenticated) return goLogin();
    me = await request('/me');
    if (me.role !== 'OWNER') return location.replace('/admin');
    find('[data-admin-email]').textContent = me.email;
    ({ branches } = await request('/branches')); branches = branches.map(b => ({ ...b, active: true }));
    for (const branch of branches) { const opt = document.createElement('option'); opt.value = branch.id; opt.textContent = branch.name; filters.elements.branchId.append(opt); }
    const requested = new URLSearchParams(location.search).get('branchId');
    if (requested && !branches.some(b => b.id === requested)) {
      const branch = await request('/branches/' + encodeURIComponent(requested));
      filters.elements.branchId.add(new Option(branch.name, branch.id));
    }
    if (requested) filters.elements.branchId.value = requested;
    find('[data-admin-content]').hidden = false; find('[data-create]').disabled = false; find('[data-admin-logout]').disabled = false; await refresh();
  } catch (error) { fail(error); }
}
scope.guard=()=>({busy,dirty:editor.open&&(profileDirty||branchesDirty)});
return init();

}
registerPage(import.meta.url, mountPage);
