import { buyerContext, buyerRequest, signalBuyer, withBrowserLock } from './buyer-api.js';
import { migrateLegacy } from './shopping-import.js';

export function serverShopping(notify) {
  let data, revision = 0, pending = false, expiryTimer;
  const state = {
    persistent: true,
    get csrf() { return data?.csrf; },
    get ready() { return Boolean(data); },
    get() { return Object.fromEntries(['cart','favorites'].map(kind => [kind, (data?.[kind] || []).map(rowKey)])); },
    catalog(kind) { return data && { products: data[kind].map(row => row.product).filter(Boolean), branches: data.branches }; },
    row(kind, key) { return data?.[kind].find(row => rowKey(row) === key); },
    async refresh() {
      const current = ++revision;
      try {
        const next = await buyerRequest('shopping');
        if (revision !== current) return;
        data = next;
        clearTimeout(expiryTimer);
        if (next.expiresIn) expiryTimer = setTimeout(() => {
          data = null; ++revision; notify();
          window.dispatchEvent(new Event('buyer:expired'));
          void state.refresh();
        }, next.expiresIn);
        notify();
      } catch (error) {
        if (revision === current) {
          // Never keep a purchasable cart projection after failed availability checks.
          if (data) {
            data = { ...data, total: '0', cart: data.cart.map(row => ({ ...row, product: null, reason: 'Не удалось проверить наличие' })) };
            notify();
          }
          report(error, state.refresh);
        }
      }
    },
    async change(kind, key, action) {
      if (!data) return false;
      if (pending) { report({ message: 'Сохраняем предыдущее изменение. Повторите действие через секунду.' }); return false; }
      const row = state.row(kind, key);
      const remove = action === 'remove' || (action === 'toggle' && row);
      if (remove && !row) return true;
      const previous = data.csrf;
      pending = true;
      let token = previous;
      try {
        if (!token) {
          const ctx = await buyerContext();
          if (ctx.email) throw Object.assign(new Error('Аккаунт изменился. Проверьте подборку.'), { status: 403 });
          token = ctx.csrf;
        }
        const move = action === 'move';
        if (move && !row) return false;
        await buyerRequest('shopping/' + kind + (move ? '/' + row.id + '/favorite' : remove ? '/' + row.id : ''), {
          method: move ? 'POST' : remove ? 'DELETE' : 'PUT', csrf: token,
          body: remove || move ? undefined : { [kind === 'cart' ? 'sku' : 'slug']: key },
        });
        signalBuyer('shopping');
        await state.refresh();
        return true;
      } catch (error) {
        if (error.status === 403) { data = null; notify(); }
        if (error.status === 409) await state.refresh();
        const intent = remove ? 'remove' : action === 'move' ? 'move' : 'add';
        report(error, async () => {
          await state.refresh();
          if (error.status === 403 || !token || data?.csrf !== token) return;
          if ((remove || intent === 'move') && state.row(kind,key)?.id !== row?.id) return;
          await state.change(kind, key, intent);
        });
        return false;
      } finally { pending = false; }
    },
  };
  function rowKey(row) { return row.key ?? '\0' + row.id; }
  function report(error, retry) {
    window.dispatchEvent(new CustomEvent('buyer:notice', { detail: { message: error.message || 'Ошибка соединения.', retry } }));
  }
  async function migrate() {
    try {
      await withBrowserLock('import', async () => {
        if (await migrateLegacy({
          context: buyerContext, confirmAccount: email => confirm(email ? 'Добавить сохранённую подборку этого устройства в аккаунт ' + email + '?' : 'Перенести сохранённую подборку в новую гостевую сессию?'),
          send: (body, csrf) => buyerRequest('shopping/import', { method: 'POST', body, csrf }),
          notify: message => report({ message }),
        })) { signalBuyer('shopping'); await state.refresh(); }
      });
    } catch (error) { report(error, migrate); }
  }
  window.addEventListener('storage', event => {
    if (event.key !== 'umarket.buyer.event') return;
    if (event.newValue?.includes('"session"')) { data = null; ++revision; notify(); location.reload(); return; }
    void state.refresh();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void state.refresh(); });
  window.addEventListener('pagehide', () => { data = null; ++revision; notify(); });
  // Keep the open cart / checkout in sync with holds created by staff on other devices.
  let availabilityRefresh = false;
  setInterval(async () => {
    if (document.hidden || pending || availabilityRefresh || !['/cart', '/checkout'].includes(location.pathname)) return;
    availabilityRefresh = true;
    try { await state.refresh(); } finally { availabilityRefresh = false; }
  }, 15000);
  queueMicrotask(() => { void state.refresh(); void migrate(); });
  return state;
}
