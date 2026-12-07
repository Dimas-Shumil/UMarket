import { buyerContext, signalBuyer } from './buyer-api.js';
export async function authRequest(path, { method = 'GET', csrf, body } = {}) {
  if (path === 'context' && method === 'GET') return buyerContext();
  const response = await fetch('/api/auth/' + path, { method, credentials: 'same-origin', cache: 'no-store',
    headers: { ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) {
    const messages = { 400: 'Проверьте введённые данные. Код или ссылка могли устареть.',
      401: 'Проверьте почту и пароль. Для входа подтвердите электронную почту.',
      403: 'Сессия изменилась. Обновите страницу.', 409: 'Согласие обновилось. Перезагрузите страницу и прочитайте новую версию.',
      429: 'Слишком много попыток. Попробуйте позже.', 503: 'Регистрация временно недоступна.' };
    throw new Error(messages[response.status] || 'Не удалось выполнить запрос. Попробуйте ещё раз.');
  }
  if (['login','logout','reset-password'].includes(path) && method === 'POST') signalBuyer('session');
  if (response.headers.get('content-type')?.includes('application/json')) return response.json();
}
