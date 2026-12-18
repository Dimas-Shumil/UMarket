// The contract separates provider I/O from the financial ledger.
export function paymentProvider(provider) {
  if (!provider || typeof provider.submit !== 'function' || typeof provider.get !== 'function') {
    throw new TypeError('Invalid payment provider');
  }
  return Object.freeze(provider);
}
