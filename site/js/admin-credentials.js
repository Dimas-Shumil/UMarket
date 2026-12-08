import { context, request } from './admin.js';
const mode = document.body.dataset.adminPage, form = document.querySelector('[data-credentials]'), status = document.querySelector('[data-admin-status]'), submit = form.querySelector('button');
const recover = mode === 'forgot-password', fragment = new URLSearchParams(location.hash.slice(1));
const id = fragment.get('id'), secret = fragment.get('token');
// Never send the token as a query parameter or store it in browser storage.
if (location.hash) history.replaceState(null, '', location.pathname);
const valid = recover || (/^[0-9a-f-]{36}$/i.test(id || '') && /^[\w-]{43}$/.test(secret || ''));
form.addEventListener('submit', async event => {
  event.preventDefault(); if (!valid) return;
  if (!recover && form.elements.password.value !== form.elements.confirmation.value) { status.textContent = 'Пароли не совпадают.'; return; }
  submit.disabled = true; status.textContent = 'Выполняется запрос…';
  try {
    await context();
    await request('/auth/' + mode, 'POST', recover ? { email: form.elements.email.value } : { id, secret, password: form.elements.password.value });
    form.reset(); status.textContent = recover ? 'Если учётная запись активна, ссылка будет отправлена на указанный email.' : 'Пароль установлен. Вернитесь ко входу в рабочий кабинет.';
    for (const input of form.querySelectorAll('input')) input.disabled = true;
  } catch (error) { status.textContent = error.status === 429 ? 'Слишком много попыток. Попробуйте позже.' : error.status === 400 ? 'Ссылка недействительна или срок действия истёк. Запросите новую ссылку.' : 'Не удалось выполнить запрос. Повторите попытку.'; submit.disabled = false; }
});
if (!valid) status.textContent = 'Ссылка недействительна. Откройте ссылку из письма или запросите новую.';
else context().then(() => { submit.disabled = false; }).catch(() => { status.textContent = 'Не удалось подключиться. Обновите страницу.'; });
