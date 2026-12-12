import { spawnSync } from 'node:child_process';
import { loadEnv } from '../config/env.js';

process.env.NODE_ENV = 'test';
try { loadEnv(); }
catch (error) { console.error(error.message); process.exit(1); }
const result = spawnSync(process.execPath, ['--test', 'tests/database.test.mjs', 'tests/database-foundation.test.mjs', 'tests/account-sessions.test.mjs', 'tests/catalog-database.test.mjs', 'tests/shopping-database.test.mjs', 'tests/admin-staff.test.mjs', 'tests/admin-employees-database.test.mjs', 'tests/branches-database.test.mjs', 'tests/admin-catalog-database.test.mjs', 'tests/media-database.test.mjs', 'tests/item-intake-database.test.mjs', 'tests/trade-consistency.test.mjs', 'tests/transfer-database.test.mjs', 'tests/order-database.test.mjs', 'tests/fitting-database.test.mjs'], {
  env: { ...process.env, JM_TEST_DB: '1' }, stdio: 'inherit',
});
if(result.status!==0)process.exitCode=result.status??1;
else {
  const extra=spawnSync(process.execPath,['--test','--test-concurrency=1','tests/concurrency-database.test.mjs','tests/mail-concurrency-database.test.mjs'],{env:{...process.env,JM_TEST_DB:'1'},stdio:'inherit'});
  process.exitCode=extra.status??1;
}
