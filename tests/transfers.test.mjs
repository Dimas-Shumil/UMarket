import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { roleAllows,canCommand,nextStatuses,noOpenTransfer,openTransferStatuses } from '../services/transfer-policy.js';
test('07.3: source and destination roles cannot substitute for each other',()=>{
 for(const role of ['OWNER','MANAGER','STAFF']){
  assert.equal(roleAllows(role,'destination','dispatch'),false);
  assert.equal(roleAllows(role,'source','receive'),false);
  assert.equal(roleAllows(role,'none','issue'),false);
  assert.equal(roleAllows(role,'source','dispatch'),true);
  assert.equal(roleAllows(role,'destination','receive'),true);
  assert.equal(roleAllows(role,'source','receive-return'),true);
 }
 assert.equal(roleAllows('STAFF','source','confirm'),false);
 assert.equal(roleAllows('STAFF','both','cancel'),false);
 assert.equal(roleAllows('MANAGER','destination','confirm'),false);
 assert.equal(roleAllows('MANAGER','source','confirm'),true);
 assert.equal(roleAllows('OWNER','both','return'),true);
});
test('07.3: finite state transitions and operational issues',()=>{
 for(const [command,[from,to]] of Object.entries(nextStatuses)){
  assert.equal(canCommand({status:from},command),true);
  assert.equal(canCommand({status:to},command),false);
 }
 for(const status of ['RECEIVED','CANCELLED','RETURNED'])for(const command of ['cancel','issue','reschedule','resolve-issue',...Object.keys(nextStatuses)])assert.equal(canCommand({status,issue:'DAMAGE'},command),false);
 assert.equal(canCommand({status:'IN_TRANSIT'},'cancel'),false);
 assert.equal(canCommand({status:'READY'},'cancel'),true);
 assert.equal(canCommand({status:'READY',issue:'DELAY'},'dispatch'),false);
 assert.equal(canCommand({status:'IN_TRANSIT',issue:'MISMATCH'},'receive'),false);
 assert.equal(canCommand({status:'IN_TRANSIT',issue:'DAMAGE'},'receive'),true);
 assert.deepEqual(noOpenTransfer.transfers.none.status.in,openTransferStatuses);
});
test('07.3: transfer UI uses protected admin routes and reuses a single operation receipt on retries',async()=>{
 const html=await readFile(new URL('../admin-pages/transfers.html',import.meta.url),'utf8');
 const script=await readFile(new URL('../site/js/admin-transfers.js',import.meta.url),'utf8');
 const migration=await readFile(new URL('../prisma/migrations/20261210070300_transfers/migration.sql',import.meta.url),'utf8');
 assert.match(html,/<!-- admin-links -->/);assert.match(html,/aria-live="polite"/);assert.match(html,/admin-transfers\.js/);
 assert.match(script,/retry=\{path,payload,onSuccess\}/);assert.match(script,/mutate\(r\.path,r\.payload,r\.onSuccess\)/);assert.doesNotMatch(script,/\.innerHTML\s*=/);
 assert.match(migration,/CREATE UNIQUE INDEX "Transfer_one_open_item"/);assert.match(migration,/DEFERRABLE INITIALLY DEFERRED/);assert.match(migration,/transfer_stock_guard/);
});
