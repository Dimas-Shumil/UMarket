import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { extractConsent, publishConsent } from '../services/legal-publication.js';
import { productionTarget } from '../services/bootstrap-target.js';

const sourcePath = new URL('../public/personal-data-consent.html', import.meta.url);
const messages = {
  USAGE: 'Использование: npm run legal:check или npm run legal:publish -- --production (интерактивно).',
  LEGAL_DRAFT: 'В HTML остались пометки проекта или уточнения. Утвердите текст и удалите служебные пометки; публикация запрещена.',
  LEGAL_MARKUP: 'Не удалось однозначно извлечь текст согласия. Проверьте структуру HTML и обычные текстовые абзацы.',
  LEGAL_REVISION: 'Проверьте номер редакции в HTML: при первой публикации № 1, при обновлении — следующий номер. Изменять опубликованную редакцию нельзя.',
  LEGAL_EXISTING_DRAFT: 'В базе есть черновик. Автоматическая публикация отменена; существующие записи сохранены.',
  LEGAL_SOURCE_CHANGED: 'HTML изменился во время подтверждения. Запустите команду снова.',
  PRODUCTION_TARGET: 'Требуется production и локальная база jewelry_market (public).',
  ABORT_ERR: 'Отменено. Изменений нет.',
};
let db, rl;
try {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === '--check';
  if (!check && (args.length !== 1 || args[0] !== '--production' || !stdin.isTTY || !stdout.isTTY)) throw new Error('USAGE');
  const html = await readFile(sourcePath, 'utf8');
  const source = extractConsent(html);
  console.log('Документ: personal-data-consent; редакция: ' + source.revision);
  console.log('SHA-256 текста: ' + source.contentHash);
  if (check) console.log('HTML проверен; БД не подключалась. Юридическое согласование необходимо отдельно.');
  else {
    const { loadEnv } = await import('../config/env.js');
    const env = loadEnv();
    if (!productionTarget(env)) throw new Error('PRODUCTION_TARGET');
    rl = createInterface({ input: stdin, output: stdout, terminal: true, historySize: 0 });
    const abort = new AbortController();
    rl.on('SIGINT', () => abort.abort());
    const phrase = 'PUBLISH CONSENT jewelry_market ' + source.revision;
    console.log('Подтвердите, что оператор утвердил именно этот текст. Публикация активирует согласие для покупателей.');
    if (await rl.question('Введите ' + phrase + ': ', { signal: abort.signal }) !== phrase) console.log('Отменено. Изменений нет.');
    else {
      if (await readFile(sourcePath, 'utf8') !== html) throw new Error('LEGAL_SOURCE_CHANGED');
      const { createDatabase } = await import('../lib/prisma.js');
      db = createDatabase(env);
      await db.connect();
      const result = await publishConsent(db.prisma, env, html);
      console.log(result.changed ? 'Согласие опубликовано. Редакция № ' + result.revision : 'Эта редакция уже опубликована. Изменений нет.');
    }
  }
} catch (error) {
  console.error(messages[error.message] || messages[error.code] || 'Публикация не выполнена. Проверьте конфигурацию, миграции и состояние юридических документов.');
  process.exitCode = 1;
} finally { rl?.close(); await db?.disconnect(); }
