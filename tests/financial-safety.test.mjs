import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('financial: control layer never invokes submit or recovery',async()=>{
 for(const file of ['financial-reconciliation.service.js','financial-provider-read.js','financial-monitoring.service.js','financial-read.service.js']){
  const s=await read('services/financial/'+file);
  assert.doesNotMatch(s,/\.(submit|recoverFenced|fetch|observeFenced|syncYooKassaRefund)\s*\(/);
  assert.doesNotMatch(s,/\.(payment|refund|offlineSale|fulfillmentItem|fiscalOperation|reservation|item)\.(create|update|delete|upsert)/);
 }
});
test('financial: audit append-only and guarded',async()=>{const s=await read('prisma/migrations/20261219090700_financial_reconciliation/migration.sql');assert.match(s,/BEFORE UPDATE OR DELETE/);assert.match(s,/fulfillment_qa_target/);assert.match(s,/DEFERRABLE INITIALLY DEFERRED/);assert.match(s,/Invalid financial observation/);});
test('financial: owner mutations use CSRF and only owner sees history',async()=>{const s=await read('routes/admin-financial.routes.js');assert.match(s,/post\('\/finances\/reconcile',auth,owner,csrf/);assert.match(s,/get\('\/finances\/history',auth,owner/);});
test('financial: Olive Motion registers route and shell',async()=>{assert.match(await read('site/js/admin-navigation.js'),/\/admin\/finances/);assert.match(await read('site/js/admin-shell.js'),/\/admin\/finances/);assert.match(await read('site/js/admin-financial.js'),/registerPage\(import.meta.url, mountPage\)/);});
