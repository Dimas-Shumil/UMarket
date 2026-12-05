import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parseEnv } from '../config/env.js';

// Unit tests never use the development/production database.
// This integration test is opt-in via npm run test:db.
test('PostgreSQL: connect, query, migrated schema and seed marker', { skip: process.env.JM_TEST_DB !== '1' }, async (t) => {
  const env = parseEnv({ ...process.env, NODE_ENV: 'test' });
  const { createDatabase } = await import('../lib/prisma.js');
  const db = createDatabase(env);
  t.after(() => db.disconnect());
  await db.connect();
  const rows = await db.probe();
  assert.equal(rows.length, 1);
  const marker = await db.prisma.infrastructureMarker.findUnique({ where: { key: 'stage-01' } });
  assert.equal(marker?.key, 'stage-01', 'Run test database migration and seed before integration test');
  const { createApp } = await import('../app.js');
  const server = createApp({ env: { ...env, LOG_LEVEL: 'silent' }, probe: db.probe }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).database, 'ok');
  } finally {
    await new Promise((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
  }
});
