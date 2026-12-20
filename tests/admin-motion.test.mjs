import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {routeFor} from '../site/js/admin-navigation.js';
const base='https://shop.example/admin';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('all protected sections use registered page modules',()=>{
 const paths=['','/branches','/employees','/categories','/collections','/products','/inventory','/orders','/fittings','/consultations','/reservations','/transfers','/sales','/finances','/settings'];
 for(const path of paths)assert.ok(routeFor('/admin'+path,base)?.module,path);
 assert.equal(routeFor('/admin/products/new',base).section,'/admin/products');
 assert.equal(routeFor('/admin/products/abcdef12-3456-7890-abcd-ef1234567890/edit',base).module,'admin-catalog.js');
 assert.equal(routeFor('/admin/orders/abcdef12-3456-7890-abcd-ef1234567890',base).module,'admin-orders.js');
 assert.equal(routeFor('/admin/inventory?item=abc',base).url.search,'?item=abc');
});
test('credentials, public routes and other origins are not soft navigation targets',()=>{
 for(const href of ['/admin/login','/admin/forgot-password','/admin/accept-invitation','/admin/reset-password','/catalog','https://other.example/admin','/admin/orders/foo','/admin/products/foo/edit'])assert.equal(routeFor(href,base),null,href);
});
test('page lifecycle scopes timers, requests, navigation and write protection',async()=>{
 const js=await read('site/js/admin-navigation.js');
 for(const pattern of [/controller\.abort\(\)/,/window\.clearInterval\(id\)/,/window\.clearTimeout\(id\)/,/if\(write&&!active\)/,/current\?\.writing/,/sameLinks\(shell\.authorized/,/current\.employee\.role!==next\.employee\.role/,/previous\?\.dispose\(\)/,/history\[replace\?'replaceState':'pushState'\]/,/new DOMParser\(\)/])assert.match(js,pattern);
 for(const file of ['branches','catalog','employees','inventory','orders','requests','trade','transfers','financial']){
  const page=await read('site/js/admin-'+file+'.js');assert.match(page,/export (?:async )?function mountPage\(scope\)/);assert.match(page,/scope\.guard=/);assert.match(page,/registerPage\(import\.meta\.url, mountPage\)/);
 }
});
test('selection indicator is persistent and reduced motion is supported',async()=>{
 const shell=await read('site/js/admin-shell.js'),css=await read('site/scss/admin.scss');
 assert.match(shell,/grouped\.prepend\(sideIndicator\)/);assert.match(shell,/nav\.prepend\(mobileIndicator\)/);assert.match(shell,/indicator\.style\.transform/);assert.match(css,/transform \.2s cubic-bezier\(\.2,\.7,\.2,1\)/);assert.match(css,/prefers-reduced-motion:reduce/);
});
