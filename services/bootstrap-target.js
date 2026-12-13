// Explicit CLI boundary for production initialization. No environment switching.
export function productionTarget(env) {
  if (env.NODE_ENV !== 'production') return null;
  try {
    const url = new URL(env.DATABASE_URL);
    const params = [...url.searchParams];
    if (!['postgresql:', 'postgres:'].includes(url.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.pathname !== '/jewelry_market' || !url.username || url.hash ||
        params.length > 1 || params.some(([k,v]) => k !== 'schema' || v !== 'public')) return null;
    return { name: 'jewelry_market', user: decodeURIComponent(url.username), port: Number(url.port || 5432) };
  } catch { return null; }
}
export async function assertProductionTarget(db, env) {
  const expected = productionTarget(env);
  if (!expected) throw new Error('PRODUCTION_TARGET');
  const [actual] = await db.$queryRaw`SELECT current_database() AS name, current_user AS username, host(inet_server_addr()) AS address, inet_server_port() AS port, current_schema() AS schema`;
  if (!actual || actual.name !== expected.name || actual.username !== expected.user ||
      !['127.0.0.1', '::1'].includes(actual.address) || Number(actual.port) !== expected.port || actual.schema !== 'public') throw new Error('PRODUCTION_TARGET');
  return expected;
}
