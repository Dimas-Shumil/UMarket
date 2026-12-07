import { appendFile, readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { loadEnv } from '../config/env.js';
import { createDatabase } from '../lib/prisma.js';
import { consentCode } from '../services/auth.service.js';
import { security } from '../config/auth.js';

const env = loadEnv();
if (env.NODE_ENV !== 'development' || !['localhost','127.0.0.1','[::1]'].includes(new URL(env.DATABASE_URL).hostname)) {
  throw new Error('Команда предназначена только для локальной базы разработки.');
}
if (!process.env.AUTH_MASTER_KEY) {
  const local = await readFile('.env','utf8');
  if (/^\s*AUTH_MASTER_KEY\s*=/m.test(local)) throw new Error('Заполните AUTH_MASTER_KEY в .env.');
  await appendFile('.env', '\nAUTH_MASTER_KEY=' + randomBytes(32).toString('hex') + '\n');
} else security(process.env.AUTH_MASTER_KEY);
const db = createDatabase(env);
try {
  await db.prisma.$transaction(async tx => {
    const doc = await tx.legalDocument.upsert({ where: { code: consentCode }, update: {}, create: { code: consentCode, title: 'Согласие на обработку персональных данных' } });
    if (await tx.legalVersion.count({ where: { documentId: doc.id } })) return;
    const content = 'Тестовое согласие для проверки регистрации на локальном компьютере. Используйте вымышленные данные.';
    await tx.legalVersion.create({ data: { documentId: doc.id, revision: 1, content,
      contentHash: createHash('sha256').update(content).digest('hex'), status: 'PUBLISHED', publishedAt: new Date() } });
  });
  console.log('Локальные настройки готовы. Существующие версии документов сохранены.');
} finally { await db.disconnect(); }
