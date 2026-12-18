import dotenv from 'dotenv';
import { z } from 'zod';
import { commercePolicy } from './commerce.js';

// Only the explicitly selected test database may be used in test mode.
dotenv.config({ quiet: true });

const pgUrl = z.string().min(1).refine((value) => {
  try {
    const url = new URL(value);
    return ['postgresql:', 'postgres:'].includes(url.protocol) && Boolean(url.hostname)
      && Boolean(url.username) && url.pathname.length > 1;
  } catch { return false; }
});
const origin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      && url.pathname === '/' && !url.search && !url.hash;
  } catch { return false; }
});
const schema = z.object({
  REFUNDS_ENABLED: z.enum(['0', '1']).default('0'),
  PAID_FULFILLMENT_ENABLED: z.enum(['0', '1']).default('0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(65535)).prefault('3000'),
  APP_URL: origin.default('http://localhost:3000'),
  TRUST_PROXY: z.enum(['0', '1']).default('0').transform(Number),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CATALOG_DEMO: z.enum(['0', '1']).default('0').transform(value => value === '1'),
  UPLOADS_DIR: z.string().trim().min(1).optional(),
  DATABASE_URL: pgUrl.optional(),
  TEST_DATABASE_URL: pgUrl.optional(),
});

function databaseName(value) {
  return decodeURIComponent(new URL(value).pathname.slice(1));
}

export function validateTestDatabase(testUrl, mainUrl) {
  if (!pgUrl.safeParse(testUrl).success) throw new Error('TEST_DATABASE_URL: требуется отдельная PostgreSQL база.');
  const name = databaseName(testUrl);
  if (!/^[a-zA-Z0-9_]+_test$/.test(name) || (mainUrl && name === databaseName(mainUrl))) {
    throw new Error('TEST_DATABASE_URL: имя отдельной тестовой базы должно заканчиваться на _test.');
  }
  return testUrl;
}

export function parseEnv(input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Некорректная конфигурация: ${fields.join(', ')}`);
  }
  const cfg = result.data;
  if (cfg.NODE_ENV === 'test') {
    cfg.DATABASE_URL = validateTestDatabase(cfg.TEST_DATABASE_URL, cfg.DATABASE_URL);
    // Never inherit the production/development upload directory in tests.
    delete cfg.UPLOADS_DIR;
  } else if (!cfg.DATABASE_URL) {
    throw new Error('DATABASE_URL: обязательная переменная окружения.');
  }
  if (cfg.NODE_ENV === 'production' && new URL(cfg.APP_URL).protocol !== 'https:') {
    throw new Error('APP_URL: в production требуется HTTPS.');
  }
  return Object.freeze({ ...cfg, ...commercePolicy({ ...input, ...cfg }) });
}

export function loadEnv() { return parseEnv(process.env); }
