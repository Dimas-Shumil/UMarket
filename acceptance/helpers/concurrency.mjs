import {BASE_URL} from '../environment.mjs';
// Prepare CSRF independently before opening the launch gate. Never retry a
// mutation automatically. All outstanding requests settle before the test exits.
export async function prepare(context,path,body,{admin=false,method='POST'}={}){
 const prefix=admin?'/api/admin':'/api';
 if(!path.startsWith('/')||path.startsWith('//')||path.includes('\\'))throw new Error('QA invalid local path');
 const r=await context.request.get(prefix+'/auth/context',{maxRedirects:0,timeout:5000});
 if(r.status()!==200)throw new Error('QA_HTTP RACE_CONTEXT expected=200 actual='+r.status());
 const {csrf}=await r.json();if(typeof csrf!=='string'||!csrf)throw new Error('QA missing CSRF');
 return async()=>{const res=await context.request.fetch(BASE_URL+prefix+path,{method,headers:{origin:BASE_URL,'x-csrf-token':csrf},data:body,maxRedirects:0,timeout:30000,maxRetries:0});const status=res.status();let row=null;if(status>=200&&status<300&&status!==204&&status!==202)row=await res.json();return {status,row};};
}
export async function race(...commands){
 if(commands.length<2||commands.length>3||commands.some(fn=>typeof fn!=='function'))throw new Error('QA invalid race participants');
 let release;const gate=new Promise(resolve=>{release=resolve;});const tasks=commands.map(async fn=>{await gate;return fn();});release();
 const results=await Promise.allSettled(tasks);if(results.some(r=>r.status==='rejected'))throw new Error('QA_RACE request failed (all participants settled)');return results.map(r=>r.value);
}
export function assertStatuses(results,allowed){const actual=results.map(r=>r.status).sort((a,b)=>a-b).join(',');if(!allowed.some(a=>[...a].sort((a,b)=>a-b).join(',')===actual))throw new Error('QA_RACE unexpected statuses: '+actual);}
export function successful(results){return results.filter(r=>r.status>=200&&r.status<300);}
