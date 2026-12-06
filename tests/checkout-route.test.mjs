import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../app.js';
const env={NODE_ENV:'development',APP_URL:'http://localhost:3000',PORT:3000,TRUST_PROXY:0,LOG_LEVEL:'silent'};
test('checkout route and assets are served without order creation',async t=>{
 const server=createApp({env,probe:async()=>1}).listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));const base='http://127.0.0.1:'+server.address().port;
 const page=await fetch(base+'/checkout');assert.equal(page.status,200);assert.equal(page.headers.get('cache-control'),'no-store');assert.match(await page.text(),/data-checkout/);
 for(const asset of ['/site/js/checkout.js','/site/js/checkout-model.js','/site/css/checkout.min.css'])assert.equal((await fetch(base+asset)).status,200);
 assert.equal((await fetch(base+'/api/checkout')).status,404);assert.equal((await fetch(base+'/checkout',{method:'POST'})).status,404);
});
