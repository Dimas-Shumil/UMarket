import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
test('07.2: administrative pages reuse protected navigation and server-backed UI',async()=>{
 for(const name of ['reservations','sales','settings']){
  const html=await readFile(new URL('../admin-pages/'+name+'.html',import.meta.url),'utf8');
  assert.match(html,/<!-- admin-links -->/);assert.match(html,/admin\.min\.css/);assert.match(html,/admin-trade\.js/);assert.match(html,/aria-live="polite"/);
 }
 const script=await readFile(new URL('../site/js/admin-trade.js',import.meta.url),'utf8');
 assert.match(script,/request\('\/trade-candidates\?/);assert.match(script,/mutate\('\/sales','POST'/);
 assert.match(script,/retry=\{path,method,payload,onSuccess\}/);assert.match(script,/expectedTotalKopecks/);assert.doesNotMatch(script,/\.innerHTML\s*=/);
});
