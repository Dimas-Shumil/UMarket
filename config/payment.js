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
