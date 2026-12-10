import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('checkout: no named personal fields, no card inputs or live payment endpoint',async()=>{
 const html=await readFile(new URL('../public/checkout.html',import.meta.url),'utf8');const form=html.match(/<form id="checkout-form"[\s\S]*?<\/form>/)[0];
 const names=[...form.matchAll(/\bname="([^"]+)"/g)].map(x=>x[1]);assert.deepEqual(names,['method','method']);assert.doesNotMatch(form,/cc-number|cc-csc|cc-exp|action="https?:/);assert.match(form,/autocomplete="off"/);
 const js=await readFile(new URL('../site/js/checkout.js',import.meta.url),'utf8');assert.doesNotMatch(js,/localStorage|shopping\.change\(|payments\//);assert.match(js,/form\.reset\(\)/);assert.match(js,/buyerRequest\('orders',\{method:'POST',csrf:serverContext\.csrf,body:serverAttempt\}/);assert.match(js,/storageWrite\(OP_KEY,operationId\)/);assert.doesNotMatch(js,/storageWrite\(OP_KEY,JSON\.stringify/);
});
