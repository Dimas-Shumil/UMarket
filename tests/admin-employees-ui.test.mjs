import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
test('06.2: staff UI is connected to API, has no embedded credentials or demo data', async () => {
  const html = await read('admin-pages/employees.html'), js = await read('site/js/admin-employees.js');
  for (const marker of ['data-filters','data-create','data-editor','data-profile-form','data-branches-form','data-confirm-form','data-pagination']) assert.ok(html.includes(marker));
  for (const action of ['invite','reset-password','revoke-sessions','disable','activate','delete']) assert.ok(html.includes(`data-action="${action}"`));
  assert.match(html, /type="password"/);
  assert.match(js, /request\('\/employees\?/);
  assert.match(js, /request\(path\(\) \+ '\/branches'/);
  assert.match(js, /request\(path\(\), 'DELETE', data\)/);
  assert.match(js, /delete: e\.email !== me\.email/);
  assert.doesNotMatch(js, /innerHTML|localStorage|sessionStorage/);
  assert.match(await read('admin-pages/dashboard.html'), /data-owner-link hidden/);
  for (const page of ['accept-invitation','reset-password','forgot-password']) assert.match(await read('admin-pages/' + page + '.html'), /data-credentials method="post"/);
  const credentials = await read('site/js/admin-credentials.js');
  assert.match(credentials, /history\.replaceState/);
  assert.doesNotMatch(credentials, /localStorage|sessionStorage/);
});
test('06.2: additive migration and challenge purposes agree', async () => {
  const schema = await read('prisma/schema.prisma'), sql = await read('prisma/migrations/20261208060200_employee_management/migration.sql');
  for (const name of ['STAFF_INVITATION','STAFF_RESET_PASSWORD','firstName','lastName','createdAt','updatedAt']) { assert.ok(schema.includes(name)); assert.ok(sql.includes(name)); }
  assert.doesNotMatch(sql, /DROP\s|DELETE\s|TRUNCATE\s/i);
});

test('06.2: employee deletion retains immutable history and prevents active archived rows', async () => {
  const schema = await read('prisma/schema.prisma'), sql = await read('prisma/migrations/20261208060300_employee_deletion/migration.sql');
  assert.match(schema, /deletedAt\s+DateTime\?/);
  assert.match(sql, /CHECK \("deletedAt" IS NULL OR NOT "active"\)/);
  assert.doesNotMatch(sql, /DROP\s|DELETE\s|TRUNCATE\s/i);
});
