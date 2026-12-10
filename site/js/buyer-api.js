export function withBrowserLock(name, work) {
  if (navigator.locks) return navigator.locks.request('umarket-' + name, work);
  return work();
}
export async function buyerRequest(path, { method = 'GET', csrf, body } = {}) {
  const response = await fetch('/api/' + path, { method, credentials: 'same-origin', cache: 'no-store',
    headers: { ...(csrf && { 'X-CSRF-Token': csrf }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body) });
  if (!response.ok) {
    const messages = { 400: 'Проверьте введённые данные.', 401: 'Войдите в личный кабинет.',
      403: 'Сессия изменилась. Обновите страницу.', 409: 'Данные изменились. Проверьте подборку и повторите действие.' };
    let error;try{error=(await response.json()).error;}catch{}
    throw Object.assign(new Error(error?.code==='ORDER_CONFLICT'?error.message:messages[response.status] || 'Не удалось сохранить или загрузить данные. Попробуйте ещё раз.'), { status: response.status, code:error?.code, details:error?.details });
  }
  if (response.status !== 204) return response.json();
}
export const buyerContext = () => withBrowserLock('session', () => buyerRequest('auth/context'));
export function signalBuyer(type) {
  try { localStorage.setItem('umarket.buyer.event', JSON.stringify([type, crypto.randomUUID()])); } catch {}
}
