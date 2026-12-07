const legacyKey = 'umarket.shopping.catalog.v1';

async function openJournal() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('umarket-shopping-import', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('journal');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function edit(db, update) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('journal', 'readwrite');
    const store = tx.objectStore('journal');
    const read = store.get('legacy');
    let value;
    read.onsuccess = () => {
      value = update(read.result);
      if (value) store.put(value, 'legacy');
      else store.delete('legacy');
    };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error || new Error('Не удалось сохранить данные переноса.'));
  });
}
function decode(raw) {
  const value = JSON.parse(raw);
  if (!Array.isArray(value?.cart) || !Array.isArray(value?.favorites)) throw new Error('Не удалось прочитать сохранённую подборку.');
  return value;
}
export async function migrateLegacy({ context, send, confirmAccount, notify, storage = localStorage, journal, makeId = () => crypto.randomUUID() }) {
  const raw = storage.getItem(legacyKey);
  if (!raw) return;
  const initial = decode(raw);
  if (!initial.cart.length && !initial.favorites.length) return;
  const ctx = await context();
  const db = journal ? null : await openJournal();
  const change = journal || (fn => edit(db, fn));
  try {
    let imported = false;
    let current = raw;
    while (current) {
      let entry = await change(old => old || { raw: current, importId: makeId(), owner: null });
      const data = decode(entry.raw);
      if (entry.owner !== ctx.owner) {
        if (entry.account) throw new Error('Для завершения переноса вернитесь в исходный аккаунт.');
        if ((ctx.email || entry.owner) && !confirmAccount(ctx.email)) return imported;
        // A guest receipt can already belong to the buyer after login. Keep its original
        // binding until acknowledged, including when a different account receives 409.
        if (!entry.owner) entry = await change(old => ({ ...old, owner: ctx.owner, account: Boolean(ctx.email) }));
      }
      const result = await send({ importId: entry.importId, favorites: data.favorites, cart: data.cart }, ctx.csrf);
      // A still-open 05.4 tab may have added more items while this request was in flight.
      const latest = storage.getItem(legacyKey);
      if (latest) {
        const remaining = decode(latest);
        for (const kind of ['cart','favorites']) {
          const processed = new Set(data[kind]);
          remaining[kind] = remaining[kind].filter(key => !processed.has(key));
        }
        if (remaining.cart.length || remaining.favorites.length) storage.setItem(legacyKey, JSON.stringify(remaining));
        else storage.removeItem(legacyKey);
      }
      await change(old => old?.importId === entry.importId ? null : old);
      imported = true;
      notify('Перенос завершён. Добавлено: ' + result.added + ', уже сохранено: ' + result.matched + ', не найдено: ' + result.missing + '.');
      current = storage.getItem(legacyKey);
    }
    return imported;
  } finally { db?.close(); }
}
