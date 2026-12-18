import { commercePolicy, isolatedPaymentTarget } from './commerce.js';
export const fakeScenarios = Object.freeze(['success','decline','delayed','lost_response','unknown','duplicate','amount_mismatch']);
export const fakeIdentity = Object.freeze({ provider:'FAKE', shopId:'fake-qa' });
export function requireFakePayment(env = process.env) {
  const cfg = commercePolicy(env);
  const name = isolatedPaymentTarget(env);
  if (process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production' || cfg.PAYMENT_MODE !== 'fake' || !name) {
    throw Object.assign(new Error('Тестовые платежи недоступны.'), { status:503 });
  }
  return name;
}
export async function assertFakeDatabase(tx, env) {
  const expected = requireFakePayment(env);
  const [target] = await tx.$queryRaw`SELECT current_database() AS name, host(inet_server_addr()) AS address`;
  if (target?.name !== expected || !['127.0.0.1','::1'].includes(target?.address)) {
    throw Object.assign(new Error('Тестовый платёж требует отдельной локальной БД.'), { status:503 });
  }
}

// Stage 09.2 deliberately does not enable YooKassa in the application runtime.
export function requireYooKassaQa(env = process.env) {
  const name = isolatedPaymentTarget(env);
  const cfg = commercePolicy(env);
  if (process.env.NODE_ENV !== 'test' || env.NODE_ENV !== 'test' ||
      process.env.JM_TEST_DB !== '1' || cfg.COMMERCE_MODE !== 'qa' ||
      !cfg.ORDERS_ENABLED || cfg.PAYMENT_MODE !== 'disabled' || !name) {
    throw Object.assign(new Error('ЮKassa доступна только в изолированном тесте 09.2.'), { status:503 });
  }
  return name;
}
export async function assertYooKassaQaDatabase(tx, env) {
  const expected = requireYooKassaQa(env);
  const [target] = await tx.$queryRaw`SELECT current_database() AS name, host(inet_server_addr()) AS address`;
  if (target?.name !== expected || !['127.0.0.1','::1'].includes(target?.address)) {
    throw Object.assign(new Error('ЮKassa требует отдельной локальной БД.'), { status:503 });
  }
}

// Read credentials only at the adapter boundary, never include them in loadEnv or logs.
export function yookassaConfig(env = process.env) {
  const fail = field => { throw new Error('Некорректная конфигурация ЮKassa: '+field); };
  const shopId = env.YOOKASSA_SHOP_ID;
  const secretKey = env.YOOKASSA_SECRET_KEY;
  if (typeof shopId !== 'string' || !/^\d{1,32}$/.test(shopId)) fail('YOOKASSA_SHOP_ID');
  if (typeof secretKey !== 'string' || !/^[\x21-\x7e]{8,256}$/.test(secretKey)) fail('YOOKASSA_SECRET_KEY');
  if (env.YOOKASSA_CAPTURE_MODE !== 'single') fail('YOOKASSA_CAPTURE_MODE');
  const timeout = env.YOOKASSA_REQUEST_TIMEOUT_MS ?? '35000';
  if (!/^\d{1,5}$/.test(String(timeout)) || Number(timeout)<1000 || Number(timeout)>35000) fail('YOOKASSA_REQUEST_TIMEOUT_MS');
  let origin;
  try {
    const url = new URL(env.APP_URL);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    origin = url.origin;
  } catch { fail('APP_URL'); }
  return Object.freeze({ shopId, secretKey, origin, capture:true, timeoutMs:Number(timeout) });
}
