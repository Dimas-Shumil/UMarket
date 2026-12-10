import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('08.2: order pages use admin navigation, existing styles, safe DOM and operation retries',async()=>{
 for(const p of ['orders','order']){const html=await read('admin-pages/'+p+'.html');assert.match(html,/<!-- admin-links -->/);assert.match(html,/admin\.min\.css/);assert.match(html,/admin-orders\.js/);assert.match(html,/aria-live="polite"/);}
 const js=await read('site/js/admin-orders.js');assert.doesNotMatch(js,/\.innerHTML\s*=|localStorage|sessionStorage/);assert.match(js,/crypto\.randomUUID\(\)/);assert.match(js,/retry=\{path,payload\}/);assert.match(js,/paymentReceived:true/);assert.match(js,/price-quote/);assert.match(js,/items\/\$\{line.id\}\/confirm/);assert.match(js,/document.hidden/);
 const checkout=await read('site/js/checkout.js'),view=await read('site/js/buyer-order-view.js');assert.match(checkout,/renderOrderDetails\(row/);assert.match(view,/READY_FOR_PICKUP/);assert.match(view,/row\.pickupCode/);assert.match(view,/row\.canCancel/);
});
