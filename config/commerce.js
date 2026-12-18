// Stage 09.2: YooKassa is an internal QA adapter, not an enabled runtime payment mode.
const local = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const fail = field => { throw new Error(`Некорректная торговая конфигурация: ${field}`); };
const flag = (value, fallback, field) => {
  if (value === undefined) return fallback;
  if (value === '1' || value === true) return true;
  if (value === '0' || value === false) return false;
  return fail(field);
};
export function isolatedPaymentTarget(env) {
  try {
    const db = new URL(env.NODE_ENV === 'test' ? env.TEST_DATABASE_URL ?? env.DATABASE_URL : env.DATABASE_URL);
    const name = decodeURIComponent(db.pathname.slice(1));
    const app = new URL(env.APP_URL ?? 'http://localhost:3000');
    if (!['postgresql:', 'postgres:'].includes(db.protocol) || !local.has(db.hostname) ||
        !local.has(app.hostname) || !local.has(env.HOST ?? '127.0.0.1') ||
        !/^(?:[a-zA-Z0-9_]+_test|jewelry_market_acceptance|jewelry_market_manual)$/.test(name) ||
        db.hash || [...db.searchParams.keys()].some(k => k !== 'schema') ||
        db.searchParams.getAll('schema').length > 1 || (db.searchParams.has('schema') && db.searchParams.get('schema') !== 'public')) return null;
    return name;
  } catch { return null; }
}
export function commercePolicy(env = process.env) {
  const runtime = env.NODE_ENV ?? 'development';
  if (!['development','test','production'].includes(runtime)) fail('NODE_ENV');
  const production = runtime === 'production';
  const mode = env.COMMERCE_MODE ?? (production ? 'demo' : 'qa');
  const payment = env.PAYMENT_MODE ?? 'disabled';
  if (!['demo','qa','retail'].includes(mode) || (production && mode === 'qa')) fail('COMMERCE_MODE');
  if (!['disabled','fake'].includes(payment)) fail('PAYMENT_MODE');
  const orders = flag(env.ORDERS_ENABLED, !production && mode === 'qa', 'ORDERS_ENABLED');
  const fittings = flag(env.FITTINGS_ENABLED, !production && mode === 'qa', 'FITTINGS_ENABLED');
  const consultations = flag(env.CONSULTATIONS_ENABLED, !production && mode === 'qa', 'CONSULTATIONS_ENABLED');
  if (mode === 'demo' && (orders || fittings)) fail('COMMERCE_MODE/ORDERS_ENABLED/FITTINGS_ENABLED');
  if (payment === 'fake' && (production || mode !== 'qa' || !isolatedPaymentTarget(env))) fail('PAYMENT_MODE');
  return Object.freeze({ COMMERCE_MODE: mode, ORDERS_ENABLED: orders, FITTINGS_ENABLED: fittings,
    CONSULTATIONS_ENABLED: consultations, PAYMENT_MODE: payment });
}
