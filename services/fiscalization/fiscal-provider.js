// The only supported adapter is explicitly a mock; no URL or credentials.
export function fiscalProvider(adapter){
 if(adapter?.kind!=='MOCK'||typeof adapter.observe!=='function')throw new Error('Only mock fiscal provider is supported');
 return Object.freeze(adapter);
}
