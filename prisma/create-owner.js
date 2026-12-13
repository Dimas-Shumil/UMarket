import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { loadEnv } from '../config/env.js';
import { productionTarget, assertProductionTarget } from '../services/bootstrap-target.js';
import { isLocalOwnerDatabase, createFirstOwner } from '../services/owner.service.js';

async function main() {
  const env = loadEnv();
  const args = process.argv.slice(2);
  const production = args.length === 1 && args[0] === '--production';
  if (args.length && !production) throw new Error('USAGE');
  if (production ? !productionTarget(env) : !isLocalOwnerDatabase(env)) throw new Error(production ? 'PRODUCTION_TARGET' : 'LOCAL_ONLY');
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('TTY_REQUIRED');
  const { createDatabase } = await import('../lib/prisma.js');
  const db = createDatabase(env);
  let muted = false;
  const output = new Writable({ write(chunk, encoding, done) { if (!muted) stdout.write(chunk, encoding); done(); } });
  output.isTTY = true;
  output.columns = stdout.columns;
  const rl = createInterface({ input: stdin, output, terminal: true, historySize: 0 });
  const abort = new AbortController();
  rl.on('SIGINT', () => abort.abort());
  async function secret(prompt) {
    stdout.write(prompt); muted = true;
    try { return await rl.question('', { signal: abort.signal }); }
    finally { muted = false; stdout.write('\n'); }
  }
  try {
    await db.connect();
    if (production) await assertProductionTarget(db.prisma, env);
    const [target] = await db.prisma.$queryRaw`SELECT current_database() AS name, host(inet_server_addr()) AS address`;
    if (target.name !== 'jewelry_market' || !['127.0.0.1', '::1'].includes(target.address)) throw new Error('LOCAL_ONLY');
    if (await db.prisma.employee.count({ where: { role: 'OWNER' } })) { console.log('Владелец уже существует. Изменений нет.'); return; }
    if (production && await rl.question('Для создания OWNER в production введите CREATE OWNER jewelry_market: ', { signal: abort.signal }) !== 'CREATE OWNER jewelry_market') throw new Error('CANCELLED');
    const email = await rl.question('Email владельца: ', { signal: abort.signal });
    const password = await secret('Пароль (12–128 символов): ');
    if (password !== await secret('Повторите пароль: ')) throw new Error('MISMATCH');
    const result = await createFirstOwner(db.prisma, { email, password });
    if (result === 'EMAIL_EXISTS') throw new Error('EMAIL_EXISTS');
    console.log(result === 'CREATED' ? 'Владелец создан. Роль: OWNER.' : 'Владелец уже существует. Изменений нет.');
  } finally { rl.close(); await db.disconnect(); }
}
try { await main(); }
catch (error) {
  const messages = { USAGE: 'Использование: npm run owner:create [-- --production]', PRODUCTION_TARGET: 'Требуется production и локальная база jewelry_market (public).', CANCELLED: 'Отменено. Изменений нет.', LOCAL_ONLY: 'Команда разрешена только для локальной базы jewelry_market в development.',
    TTY_REQUIRED: 'Требуется интерактивный терминал.', MISMATCH: 'Пароли не совпадают.', EMAIL_EXISTS: 'Email уже занят. Повышение прав запрещено.' };
  console.error(messages[error.message] || (error.name === 'ZodError' ? 'Проверьте email и длину пароля.' : 'Создание владельца не выполнено. Проверьте конфигурацию и миграции.'));
  process.exitCode = 1;
}
