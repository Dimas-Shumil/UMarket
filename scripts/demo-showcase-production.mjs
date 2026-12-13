import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { productionTarget } from '../services/bootstrap-target.js';
import { demoAssets } from '../services/demo-catalog-bootstrap.js';
import { showcaseProducts, replaceDemoShowcase, removeDemoShowcase } from '../services/demo-catalog-showcase.js';

const messages = {
  PRODUCTION_TARGET: 'Требуется production и локальная база jewelry_market (public).',
  USAGE: 'Используйте catalog:demo:check, catalog:demo:replace или catalog:demo:remove:v2.',
  DEMO_NOT_EMPTY: 'В каталоге есть другие опубликованные товары. Операция отменена.',
  DEMO_CHANGED: 'Исходные демонстрационные записи изменились или отсутствуют. Операция отменена.',
  DEMO_BRANCHES: 'Не найдены четыре активных филиала.',
  DEMO_DICTIONARIES: 'Не найдены опубликованные справочники.',
  DEMO_ASSET: 'Не удалось прочитать фотографию.',
  DEMO_ASSET_CONFLICT: 'Конфликт существующего изображения. Изменений нет.',
  P2003: 'Записи связаны с другими объектами. Операция отменена.',
  P2004: 'Ограничение базы данных. Операция отменена.',
  P2034: 'Конкурентное изменение данных. Операция отменена; повторите позже.',
};
let db, rl;
try {
  const [action, ...extra] = process.argv.slice(2);
  if (!['check','replace','remove'].includes(action) || extra.length) throw new Error('USAGE');
  if (action === 'check') {
    const assets = await demoAssets(showcaseProducts);
    console.log(`Новая витрина: ${showcaseProducts.length} карточек, ${assets.size} уникальных фотографий. БД не подключалась.`);
  } else {
    if (!stdin.isTTY || !stdout.isTTY) throw new Error('USAGE');
    const { loadEnv } = await import('../config/env.js');
    const env = loadEnv();
    if (!productionTarget(env)) throw new Error('PRODUCTION_TARGET');
    rl = createInterface({ input: stdin, output: stdout, terminal: true, historySize: 0 });
    const abort = new AbortController();
    rl.on('SIGINT', () => abort.abort());
    const phrase = (action === 'replace' ? 'REPLACE' : 'REMOVE') + ' DEMO jewelry_market V2';
    console.log(action === 'replace' ? 'Замена старой демонстрационной витрины на новую (12 карточек). Только для закрытой демонстрации. Связанные с историей записи архивируются.' : 'Удаление новой демонстрационной витрины. Связанные с историей записи архивируются.');
    if (await rl.question('Введите ' + phrase + ': ', { signal: abort.signal }) !== phrase) console.log('Отменено. Изменений нет.');
    else {
      const { createDatabase } = await import('../lib/prisma.js');
      db = createDatabase(env);
      await db.connect();
      const result = await (action === 'replace' ? replaceDemoShowcase : removeDemoShowcase)(db.prisma, env);
      console.log(`Добавлено: ${result.added ?? 0}; удалено: ${result.deleted}; архивировано: ${result.archived}`);
    }
  }
} catch (error) {
  console.error(messages[error.message] || messages[error.code] || `Операция не выполнена (${error.code ?? error.name ?? 'Error'}). Проверьте конфигурацию и связанные записи.`);
  process.exitCode = 1;
} finally { rl?.close(); await db?.disconnect(); }
