import { loadEnv } from '../config/env.js';
import { createDatabase } from '../lib/prisma.js';

let database;
try {
  const env = loadEnv();
  if (env.NODE_ENV === 'production') throw new Error('Seed is disabled in production');
  database = createDatabase(env);
  await database.connect();
  await database.prisma.infrastructureMarker.upsert({ where: { key: 'stage-01' }, create: { key: 'stage-01' }, update: {} });
  console.log('Техническая запись stage-01 готова.');
} catch { console.error('Seed не выполнен: проверьте окружение и миграции.'); process.exitCode = 1; }
finally { await database?.disconnect(); }
