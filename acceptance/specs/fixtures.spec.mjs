import { test,expect } from '@playwright/test';
import { BASE_URL } from '../environment.mjs';
import { fixtureContext } from '../helpers/fixture-context.mjs';
import { employeeDefinitions,buyerAliases } from '../fixtures/definitions.mjs';
// Native fetch deliberately keeps password/cookie values out of Playwright request traces.
async function login(scope,credentials){
  const prefix=scope==='ADMIN'?'/api/admin':'/api';let cookie='';
  async function send(path,options={}){
    const response=await fetch(BASE_URL+path,{...options,redirect:'error',signal:AbortSignal.timeout(10000),headers:{...(cookie&&{cookie}),origin:BASE_URL,...options.headers}});
    const value=response.headers.getSetCookie()?.[0];if(value)cookie=value.split(';')[0];return response;
  }
  const context=await send(prefix+'/auth/context');expect(context.status).toBe(200);
  const {csrf}=await context.json();const logged=await send(prefix+'/auth/login',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify(credentials)});
  expect(logged.status).toBe(204);return send;
}
test('A02: every seeded instance is available via real HTTP catalog and media',async({request})=>{
  const fixtures=await fixtureContext();test.setTimeout(120000);
  expect(fixtures.counts.items).toBe(30);
  for(const item of Object.values(fixtures.items)){
    const response=await request.get(`/api/catalog/${item.slug}?item=${encodeURIComponent(item.sku)}`);expect(response.status()).toBe(200);
    const result=await response.json();expect(result.demo).toBe(false);expect(result.product.itemId).toBe(item.id);expect(result.product.photos.length).toBe(item.photos.length);
    for(const asset of item.photos){const photo=await request.get(`/media/${asset}/thumb.webp`);expect(photo.status()).toBe(200);expect(photo.headers()['content-type']).toContain('image/webp');}
  }
});
test('A02: prepared staff log in, real item access respects assignments',async()=>{
  const qa=await fixtureContext();test.setTimeout(120000);
  for(const d of employeeDefinitions){const send=await login('ADMIN',qa.credentials(d.alias));const response=await send('/api/admin/me');expect(response.status).toBe(200);expect((await response.json()).role).toBe(d.role);
    const allowed=Object.values(qa.items).find(i=>d.role==='OWNER'||d.branches.some(b=>qa.branches[b]===i.branchId));expect((await send('/api/admin/items/'+allowed.id)).status).toBe(200);
    if(d.role!=='OWNER'){const denied=Object.values(qa.items).find(i=>!d.branches.some(b=>qa.branches[b]===i.branchId));expect((await send('/api/admin/items/'+denied.id)).status).toBe(404);}
    const context=await send('/api/admin/auth/context');await send('/api/admin/auth/logout',{method:'POST',headers:{'x-csrf-token':(await context.json()).csrf}});
  }
});
test('A02: prepared customers log in through actual buyer authentication',async()=>{
  const qa=await fixtureContext();test.setTimeout(90000);
  for(const alias of buyerAliases){const send=await login('BUYER',qa.credentials(alias));const ctx=await send('/api/auth/context');expect(ctx.status).toBe(200);const data=await ctx.json();expect(data.email).toBe(qa.accounts[alias].email);expect((await send('/api/auth/logout',{method:'POST',headers:{'x-csrf-token':data.csrf}})).status).toBe(204);}
});
