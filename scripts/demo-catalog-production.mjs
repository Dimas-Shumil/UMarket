import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadEnv } from '../config/env.js';
import { productionTarget, assertProductionTarget } from '../services/bootstrap-target.js';
import { seedDemoCatalog, removeDemoCatalog } from '../services/demo-catalog-bootstrap.js';
const messages = {
  PRODUCTION_TARGET: 'Требуется production и локальная база jewelry_market (public).',
  USAGE: 'Использование: npm run catalog:demo:seed или npm run catalog:demo:remove (интерактивно).',
  DEMO_NOT_EMPTY: 'Каталог не пуст. Наполнение отменено.',
  DEMO_BRANCHES: 'Не найдены четыре активных филиала из миграций.',
  DEMO_DICTIONARIES: 'Не найдены опубликованные справочники.',
  DEMO_CHANGED: 'Демонстрационные записи изменены. Автоматическое удаление запрещено.',
  DEMO_ASSET_CONFLICT: 'Конфликт существующего изображения. Изменений нет.',
  P2003: 'Есть связанные бизнес-записи. Удаление отменено целиком.',
};
let db, rl;
try {
  const [action, ...extra] = process.argv.slice(2);
  if (!['seed','remove'].includes(action) || extra.length || !stdin.isTTY || !stdout.isTTY) throw new Error('USAGE');
  const env = loadEnv();
  if (!productionTarget(env)) throw new Error('PRODUCTION_TARGET');
  const { createDatabase } = await import('../lib/prisma.js');
  db = createDatabase(env);
  await db.connect();
  await assertProductionTarget(db.prisma, env);
  rl = createInterface({ input: stdin, output: stdout, terminal: true, historySize: 0 });
  const abort = new AbortController();
  rl.on('SIGINT', () => abort.abort());
  const phrase = (action === 'seed' ? 'SEED' : 'REMOVE') + ' DEMO jewelry_market';
  console.log(action === 'seed' ? 'ВНИМАНИЕ: демонстрационные товары станут доступны в рабочем каталоге. Только для закрытой демонстрации.' : 'Удаляются только неизменённые демонстрационные товары без связанной истории.');
  if (await rl.question('Введите ' + phrase + ': ', { signal: abort.signal }) !== phrase) console.log('Отменено. Изменений нет.');
  else {
    const count = await (action === 'seed' ? seedDemoCatalog : removeDemoCatalog)(db.prisma);
    console.log((action === 'seed' ? 'Добавлено: ' : 'Удалено: ') + count);
  }
} catch (error) {
  console.error(messages[error.message] || messages[error.code] || 'Операция не выполнена. Проверьте конфигурацию, миграции и связанные записи.');
  process.exitCode = 1;
} finally { rl?.close(); await db?.disconnect(); }
