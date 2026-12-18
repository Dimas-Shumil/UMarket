import { startReservationExpiry } from './services/reservation.service.js';
import http from 'node:http';
import { loadEnv } from './config/env.js';
import {assertFiscalRuntimeDisabled} from './config/fiscalization.js';
import {paymentSyncConfig} from './config/payment-sync.js';
import { createLogger, safeErrorType } from './lib/logger.js';
import { createApp } from './app.js';
import { createCatalog } from './services/catalog.service.js';

import { security } from './config/auth.js';
import { adminRoutes } from './routes/admin.routes.js';
import { authRouter } from './routes/auth.routes.js';
import { startMailer } from './services/mail.service.js';

let server, database, logger, startup, stopMail, stopReservations;
let stopping = false;

async function shutdown(reason, exitCode = 0) {
  if (stopping) return;
  stopping = true;
  logger?.info({ reason }, 'Shutdown started');
  const timer = setTimeout(() => { server?.closeAllConnections(); process.exit(1); }, 10_000);
  try {
    await startup?.catch(() => { exitCode = 1; });
    if (server?.listening) await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeIdleConnections();
    });
    await stopMail?.();
    await stopReservations?.();
    await database?.disconnect();
    logger?.info({ reason }, 'Shutdown completed');
  } catch { exitCode = 1; logger?.error('Shutdown failed'); }
  finally { clearTimeout(timer); process.exitCode = exitCode; }
}

async function start() {
  const env = loadEnv();
  assertFiscalRuntimeDisabled(process.env);
  const sync=paymentSyncConfig(process.env);
  if(sync.enabled||sync.webhook)throw new Error('Синхронизация 09.3 доступна только через изолированную QA-фабрику.');
  logger = createLogger(env);
  const { createDatabase } = await import('./lib/prisma.js');
  if (stopping) return;
  database = createDatabase(env);
  await database.connect();
  if (stopping) return;
  const auth = security(process.env.AUTH_MASTER_KEY);
  const apiRouter = authRouter(database.prisma, auth, env);
  stopReservations = startReservationExpiry(database.prisma, logger, auth);
  stopMail = startMailer(database.prisma, auth, env, logger);
  server = http.createServer(createApp({ env, logger, probe: database.probe, apiRouter, admin: adminRoutes(database.prisma, auth, env), catalog: createCatalog(database.prisma) }));
  server.requestTimeout = 120_000; // Bounded multipart transfers (25 MiB).
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;
  server.maxRequestsPerSocket = 1000;
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(env.PORT, env.HOST, () => {
      server.off('error', onError);
      server.on('error', () => void shutdown('HTTP_ERROR', 1));
      resolve();
    });
  });
  if (env.NODE_ENV === 'development') {
    console.log(`Сервер запущен: http://localhost:${env.PORT}/`);
  } else {
    logger.info({ port: env.PORT }, 'Server started');
  }
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', () => void shutdown('UNHANDLED_REJECTION', 1));
process.on('uncaughtException', () => void shutdown('UNCAUGHT_EXCEPTION', 1));
startup = start();
try { await startup; }
catch (error) {
  if (logger) logger.fatal({ errorType: safeErrorType(error) }, 'Startup failed: check database, Prisma Client and port');
  else console.error('Ошибка конфигурации:', error.message);
  await shutdown('STARTUP_ERROR', 1);
}
