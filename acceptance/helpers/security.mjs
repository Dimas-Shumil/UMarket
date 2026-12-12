import {BASE_URL} from '../environment.mjs';
// Never print response bodies, cookies, user data or supplied secrets on failure.
export async function denial(c,path,status,{method='GET',data,headers={}}={}){
 if(!path.startsWith('/api/')||path.includes('\\'))throw new Error('QA invalid protected path');
 const r=await c.request.fetch(BASE_URL+path,{method,headers:{origin:BASE_URL,...headers},...(data!==undefined&&{data}),maxRedirects:0,timeout:15000});
 if(r.status()!==status)throw new Error(`QA_HTTP SECURITY expected=${status} actual=${r.status()}`);
 const content=await r.text();if(/(?:passwordHash|secretDigest|tokenDigest|AUTH_MASTER_KEY|PrismaClientKnownRequestError|SELECT .* FROM)/i.test(content))throw new Error('QA sensitive error response');
 return r;
}
export function rejectLeaked(content,values){for(const v of values)if(typeof v==='string'&&v.length>=8&&content.includes(v))throw new Error('QA protected data in denied response');}
