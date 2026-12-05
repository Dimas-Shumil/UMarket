import pino from 'pino';

export function createLogger(env, destination) {
  return pino({
    level: env.LOG_LEVEL,
    base: { service: 'jewelry-market', environment: env.NODE_ENV },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: ['password', 'token', 'secret', 'authorization', 'cookie', 'databaseUrl',
      '*.password', '*.token', '*.secret', 'req.headers', 'res.headers', 'req.body'], censor: '[REDACTED]' },
  }, destination);
}

// Never send arbitrary error messages, query strings, bodies or headers to logs.
export function safeErrorType(error) {
  if (error instanceof TypeError) return 'TypeError';
  if (error instanceof SyntaxError) return 'SyntaxError';
  if (error instanceof RangeError) return 'RangeError';
  return 'Error';
}
