export function saleBase(catalog, reserved = null) {
  return reserved !== null && reserved < catalog ? reserved : catalog;
}
export function discountLimit(role, settings) {
  if (role === 'OWNER') return null;
  if (role === 'MANAGER') return settings.managerDiscountLimitBps;
  if (role === 'STAFF') return settings.staffDiscountLimitBps;
  throw new Error('Unsupported role');
}
// All input is integer kopecks / basis points. Round down, never exceed limit.
export function calculateSale(base, mode, value, limit, reason) {
  if (typeof base !== 'bigint' || base <= 0n || !/^[0-9]{1,16}$/.test(value)) return null;
  const n = BigInt(value);
  const discount = mode === 'percent' ? base * n / 10000n : mode === 'rubles' ? n : mode === 'total' ? base - n : -1n;
  if (mode === 'percent' && n >= 10000n || discount < 0n || discount >= base ||
    (limit !== null && (discount * 10000n > base * BigInt(limit) || (mode === 'percent' && n > BigInt(limit)))) ||
    (discount > 0n && !reason?.trim())) return null;
  return { discount, total: base - discount };
}
