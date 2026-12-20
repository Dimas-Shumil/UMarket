import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {formatKopecks,localDays,loadOverview} from '../site/js/admin-overview.js';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('dashboard formats kopecks exactly, including values above safe integer range',()=>{
 assert.equal(formatKopecks(123456n),'1\u00a0234,56 ₽');
 assert.equal(formatKopecks('900719925474099300'),'9\u00a0007\u00a0199\u00a0254\u00a0740\u00a0993 ₽');
 assert.equal(formatKopecks(0n),'0 ₽');
});
test('seven local calendar days are contiguous and include today',()=>{
 const now=new Date(2026,11,14,12),days=localDays(now);
 assert.equal(days.length,7);assert.equal(days[0].from.getDate(),8);assert.equal(days[6].from.getDate(),14);
 for(let i=0;i<6;i++)assert.equal(+days[i].to,+days[i+1].from);
 assert.equal(days[6].to.getDate(),15);
});
test('overview preserves unavailable values instead of reporting zero',async()=>{
 const nodes=new Map(),root={textContent:'Загрузка',classList:{remove(){}}};
 globalThis.document={querySelector:s=>s==='[data-sales-chart]'?root:null,querySelectorAll:s=>{if(!nodes.has(s))nodes.set(s,[{textContent:'—'}]);return nodes.get(s);}};
 try {const urls=[];await loadOverview(async url=>{urls.push(url);if(url.startsWith('/orders/summary'))return {pending:2,urgent:0};if(url.startsWith('/reservations'))return {total:3};throw new Error('unavailable');});
 assert.equal(nodes.get('[data-overview="pending"]')[0].textContent,'2');assert.equal(nodes.get('[data-overview="reservations"]')[0].textContent,'3');assert.equal(root.textContent,'Не удалось загрузить динамику продаж.');assert.equal(urls.filter(u=>u.startsWith('/sales?')).length,7);
 } finally {delete globalThis.document;}
});
test('new navigation derives permissions from existing HTML and uses native dialogs',async()=>{
 const js=await read('site/js/admin-shell.js'),html=await read('admin-pages/dashboard.html');
 assert.match(js,/sidebar\.querySelectorAll\('a\[href\]'\)/);assert.match(js,/modal\.append\(sidebar\)/);assert.match(js,/modal\.showModal\(\)/);assert.match(js,/workspace\.prepend\(sidebar\)/);assert.doesNotMatch(js,/innerHTML|localStorage|sessionStorage/);
 assert.match(html,/<!-- admin-links -->/);assert.match(html,/data-admin-logout/);assert.match(html,/data-role-label/);
});

test('Olive Glass selects use the same-origin icon permitted by strict CSP',async()=>{
 const scss=await read('site/scss/admin.scss'),css=await read('site/css/admin.min.css'),svg=await read('site/icons/admin-select-chevron.svg'),security=await read('middleware/security.js');
 for(const source of [scss,css]){
  assert.match(source,/url\(["']?\/site\/icons\/admin-select-chevron\.svg["']?\)/);
  assert.doesNotMatch(source,/data:image\/svg\+xml/);
 }
 assert.match(svg,/viewBox=['"]0 0 16 16['"]/);
 assert.match(svg,/stroke=['"]#505744['"]/);
 assert.match(security,/imgSrc: \["'self'"\]/);
});
