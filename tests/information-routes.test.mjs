import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../app.js';
const routes=['about','stores','contacts','delivery','guarantees-returns','fitting','installments','exchange','privacy-policy','personal-data-consent','offer','marketing-consent','cookies'];
for(const NODE_ENV of ['development','production'])test('information: explicit read-only routes '+NODE_ENV,async t=>{
 const env={NODE_ENV,APP_URL:NODE_ENV==='production'?'https://shop.example':'http://localhost:3000',PORT:3000,TRUST_PROXY:0,LOG_LEVEL:'silent'};
 const server=createApp({env,probe:async()=>1}).listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));const base='http://127.0.0.1:'+server.address().port;
 for(const path of routes){const res=await fetch(base+'/'+path);assert.equal(res.status,200,path);assert.match(await res.text(),/info-page/);assert.match(res.headers.get('x-robots-tag'),/noindex/);}
 // Public information pages are read-only.
 for(const path of ['/fitting','/exchange'])assert.equal((await fetch(base+path,{method:'POST'})).status,404,path);
 // The API origin guard runs before the not-found handler.
 for(const path of ['/api/fittings','/api/refunds']){
  assert.equal((await fetch(base+path,{method:'POST'})).status,403,path+' without Origin');
  assert.equal((await fetch(base+path,{method:'POST',headers:{Origin:'https://untrusted.example'}})).status,403,path+' with foreign Origin');
  assert.equal((await fetch(base+path,{method:'POST',headers:{Origin:new URL(env.APP_URL).origin}})).status,404,path+' with allowed Origin');
 }
 for(const path of ['/site/js/fitting.js','/site/js/information.js','/site/js/branch-data.js','/site/css/information.min.css'])assert.equal((await fetch(base+path)).status,200,path);
 const redirect=await fetch(base+'/delivery-terms',{redirect:'manual'});assert.equal(redirect.status,301);assert.equal(redirect.headers.get('location'),'/delivery');
});
