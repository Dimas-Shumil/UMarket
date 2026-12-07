import { serverShopping } from './server-shopping.js';
import { demoCatalog } from './catalog-mode.js';

export const STORAGE_KEY = 'umarket.shopping.demo.v1';
const validId = id => typeof id === 'string' && /^[a-z0-9-]{1,120}$/.test(id);
const validPublicId = id => typeof id === 'string' && id.length > 0 && id.length <= 512 && !id.includes('\0');
export function normalizeState(value, acceptsId = validId) {
  const ids = list => Array.isArray(list) ? [...new Set(list.filter(acceptsId))].slice(0, 500) : [];
  return { favorites: ids(value?.favorites), cart: ids(value?.cart) };
}
export function changeState(state, list, id, action, acceptsId = validId) {
  const next = normalizeState(state, acceptsId);
  if (!['favorites','cart'].includes(list) || !acceptsId(id)) return next;
  const exists = next[list].includes(id);
  if (action === 'remove' || (action === 'toggle' && exists)) next[list] = next[list].filter(x => x !== id);
  else if (['add','toggle'].includes(action) && !exists && next[list].length < 500) next[list].push(id);
  return next;
}
const hasPrice = value => (Number.isSafeInteger(value) && value > 0) || (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value));
export const canAdd = product => Boolean(product && hasPrice(product.price) && product.branches?.length);
export const cartId = product => product.item ?? product.slug;
export function cartSummary(ids, products) {
  const byId = new Map(products.map(product => [cartId(product), product]));
  const items = [...new Set(ids)].map(id => ({ id, product: byId.get(id) ?? null }));
  const available = items.filter(item => canAdd(item.product));
  const sum = available.reduce((total, item) => total + BigInt(item.product.price), 0n);
  const total = sum <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(sum) : sum.toString();
  return { items, total, blocked: items.length - available.length };
}
export function createShoppingState(storage, notify = () => {}, key = STORAGE_KEY) {
  const acceptsId = key === STORAGE_KEY ? validId : validPublicId;
  let state = normalizeState(null);
  let persistent = true;
  function read() {
    if (!persistent) return state;
    try {
      const raw=storage.getItem(key);
      try { state=normalizeState(JSON.parse(raw), acceptsId); } catch { state=normalizeState(null); }
    } catch { persistent = false; }
    return state;
  }
  read();
  return {
    get: () => normalizeState(read(), acceptsId),
    get persistent() { return persistent; },
    change(list,id,action) {
      state = changeState(read(),list,id,action,acceptsId);
      if (persistent) { try { storage.setItem(key,JSON.stringify(state)); } catch { persistent = false; } }
      notify();
      return normalizeState(state, acceptsId);
    },
    refresh() { read(); notify(); },
  };
}
let storage;
try { storage = typeof window !== 'undefined' ? window.localStorage : null; } catch { storage = null; }
const notify = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event('shopping:change')); };
export const shopping = !demoCatalog && typeof window !== 'undefined' ? serverShopping(notify) : createShoppingState(storage, notify, STORAGE_KEY);
if (demoCatalog && typeof window !== 'undefined') {
  window.addEventListener('storage', e => { if(e.key===STORAGE_KEY || e.key===null) shopping.refresh(); });
  window.addEventListener('pageshow', () => shopping.refresh());
}
