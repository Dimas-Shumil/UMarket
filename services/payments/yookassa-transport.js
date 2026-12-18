const PAYMENT_API = 'https://api.yookassa.ru/v3/payments';
const REFUND_API = 'https://api.yookassa.ru/v3/refunds';
const MAX_RESPONSE_BYTES = 128 * 1024;
export const yookassaId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
export const providerError = code => Object.assign(new Error('Ошибка обращения к платёжному провайдеру.'), { providerCode:code });
export const errorCodes = Object.freeze(['AUTH_ERROR','REQUEST_REJECTED','NOT_FOUND','RATE_LIMIT','PROVIDER_ERROR','TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','IDENTITY_CONFLICT']);

async function abortable(promise,signal){
 if(signal.aborted)throw providerError('TIMEOUT');
 let abort;try{return await Promise.race([promise,new Promise((_,reject)=>{abort=()=>reject(providerError('TIMEOUT'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);}
 finally{if(abort)signal.removeEventListener('abort',abort);}
}
async function boundedJson(response) {
  const type = response.headers.get('content-type') ?? '';
  if (!/^application\/json(?:\s*;|$)/i.test(type) || !response.body) throw providerError('INVALID_RESPONSE');
  const reader = response.body.getReader();
  let total=0; const chunks=[];
  try {
    while (true) {
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>MAX_RESPONSE_BYTES)throw providerError('INVALID_RESPONSE');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

// No real transport is selected by the application in 09.2. An explicit fetch
// implementation is mandatory, including for all automated tests.
function transport(config, fetchImpl, API) {
  if(typeof fetchImpl!=='function')throw new TypeError('Explicit YooKassa transport required');
  const auth='Basic '+Buffer.from(config.shopId+':'+config.secretKey,'utf8').toString('base64');
  async function request(method,path,body,key,externalSignal) {
    const headers={Authorization:auth,Accept:'application/json'};
    if(method==='POST'){
      if(!yookassaId(key)||typeof body!=='string')throw new TypeError('Invalid payment request');
      headers['Idempotence-Key']=key;headers['Content-Type']='application/json';
    }
    const timeout=AbortSignal.timeout(config.timeoutMs);
    const signal=externalSignal?AbortSignal.any([timeout,externalSignal]):timeout;
    try {
      if(signal.aborted)throw providerError('TIMEOUT');
      const response=await abortable(Promise.resolve().then(()=>{if(signal.aborted)throw providerError('TIMEOUT');return fetchImpl(API+path,{method,headers,body,signal,redirect:'error',cache:'no-store'});}),signal);
      const status=response.status;
      if(status!==200 && status!==201) {
        await response.body?.cancel().catch(()=>{});
        const error=providerError(status===401||status===403?'AUTH_ERROR':status===404?'NOT_FOUND':status===429?'RATE_LIMIT':status>=500?'PROVIDER_ERROR':status>=400&&status<500?'REQUEST_REJECTED':'INVALID_RESPONSE');
        if(status===429){const retry=response.headers.get('retry-after');const ms=/^\d{1,8}$/.test(retry??'')?Number(retry)*1000:Date.parse(retry)-Date.now();if(Number.isFinite(ms)&&ms>0)error.retryAfterMs=Math.min(ms,86400000);}
        throw error;
      }
      try { return await abortable(boundedJson(response),signal); }
      catch(error) { if(signal.aborted)throw providerError('TIMEOUT'); if(errorCodes.includes(error?.providerCode))throw error; throw providerError('INVALID_RESPONSE'); }
    } catch(error) {
      if(!signal.aborted&&errorCodes.includes(error?.providerCode))throw error;
      throw providerError(signal.aborted?'TIMEOUT':'NETWORK_ERROR');
    }
  }
  return Object.freeze({
    submit:(body,key,signal)=>request('POST','',body,key,signal),
    get:(id,signal)=>{if(!yookassaId(id))throw providerError('INVALID_RESPONSE');return request('GET','/'+id,undefined,undefined,signal);},
    ...(API===REFUND_API?{listRefunds:(paymentId,cursor,signal)=>{
      if(!yookassaId(paymentId)||cursor!=null&&(typeof cursor!=='string'||!cursor||cursor.length>512))throw providerError('INVALID_RESPONSE');
      const query=new URLSearchParams({payment_id:paymentId,limit:'10'});if(cursor)query.set('cursor',cursor);return request('GET','?'+query,undefined,undefined,signal);
    }}:{}),
    list:({from,to,cursor,signal})=>{
      if(!Number.isFinite(+from)||!Number.isFinite(+to)||+from>+to||cursor!=null&&(typeof cursor!=='string'||cursor.length>512))throw providerError('INVALID_RESPONSE');
      const query=new URLSearchParams({'created_at.gte':from.toISOString(),'created_at.lte':to.toISOString(),limit:'10'});
      if(cursor)query.set('cursor',cursor);return request('GET','?'+query,undefined,undefined,signal);
    }
  });
}

export const createYooKassaTransport=(config,fetchImpl)=>transport(config,fetchImpl,PAYMENT_API);
export const createYooKassaRefundTransport=(config,fetchImpl)=>{
 if(config.test!==true||config.secretKey!=='mock-yookassa-09.6'||typeof fetchImpl!=='function'||fetchImpl===globalThis.fetch)throw new Error('Explicit mock refund transport required');
 return transport(config,fetchImpl,REFUND_API);
};
