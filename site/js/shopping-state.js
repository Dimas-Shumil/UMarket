// Demo-only browser state. Never stores prices, personal data or reservations.
export const STORAGE_KEY = 'umarket.shopping.demo.v1';
const validId = id => typeof id === 'string' && /^[a-z0-9-]{1,120}$/.test(id);
export function normalizeState(value) {
  const ids = list => Array.isArray(list) ? [...new Set(list.filter(validId))].slice(0, 500) : [];
  return { favorites: ids(value?.favorites), cart: ids(value?.cart) };
}
export function changeState(state, list, id, action) {
  const next = normalizeState(state);
  if (!['favorites','cart'].includes(list) || !validId(id)) return next;
  const exists = next[list].includes(id);
  if (action === 'remove' || (action === 'toggle' && exists)) next[list] = next[list].filter(x => x !== id);
  else if (['add','toggle'].includes(action) && !exists && next[list].length < 500) next[list].push(id);
  return next;
}
export const canAdd = product => Boolean(product && Number.isSafeInteger(product.price) && product.price > 0 && product.branches?.length);
export function cartSummary(ids, products) {
  const byId = new Map(products.map(p => [p.slug,p]));
  const items = [...new Set(ids)].map(id => ({id, product:byId.get(id) ?? null}));
  const available = items.filter(item => canAdd(item.product));
  return {items, total:available.reduce((sum,item) => sum + item.product.price,0), blocked:items.length-available.length};
}
export function createShoppingState(storage, notify = () => {}) {
  let state = normalizeState(null);
  let persistent = true;
  function read() {
    if (!persistent) return state;
    try {
      const raw=storage.getItem(STORAGE_KEY);
      try { state=normalizeState(JSON.parse(raw)); } catch { state=normalizeState(null); }
    } catch { persistent = false; }
    return state;
  }
  read();
  return {
    get: () => normalizeState(read()),
    get persistent() { return persistent; },
    change(list,id,action) {
      state = changeState(read(),list,id,action);
      if (persistent) { try { storage.setItem(STORAGE_KEY,JSON.stringify(state)); } catch { persistent = false; } }
      notify();
      return normalizeState(state);
    },
    refresh() { read(); notify(); },
  };
}
let storage;
try { storage = typeof window !== 'undefined' ? window.localStorage : null; } catch { storage = null; }
export const shopping = createShoppingState(storage, () => { if(typeof window !== 'undefined') window.dispatchEvent(new Event('shopping:change')); });
if(typeof window !== 'undefined') {
  window.addEventListener('storage', e => { if(e.key===STORAGE_KEY || e.key===null) shopping.refresh(); });
  window.addEventListener('pageshow', () => shopping.refresh());
}
