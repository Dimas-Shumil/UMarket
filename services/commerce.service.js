import { commercePolicy } from '../config/commerce.js';
export function requireCommerce(feature, env = process.env) {
  const cfg = commercePolicy(env);
  const flag = { orders:'ORDERS_ENABLED', fittings:'FITTINGS_ENABLED', consultations:'CONSULTATIONS_ENABLED' }[feature];
  if (!flag) throw new Error('Unsupported commerce feature');
  if (!cfg[flag]) throw Object.assign(new Error('Торговая функция временно недоступна.'), { status:503 });
  return cfg;
}
// Persistent flags are populated by PostgreSQL, including both legacy showcases.
export const demoStock = item => item?.isDemo === true || item?.product?.isDemo === true ||
  /^(?:SHOWCASE-|DEMO-)/i.test(item?.sku ?? '') || /^demo-showcase-/i.test(item?.product?.slug ?? '');
