// Prisma 7 adapter-pg serializes DateTime using UTC wall-clock values. PostgreSQL
// must interpret and return those values in UTC on every pooled connection.
// A URL-level options parameter takes precedence over node-pg config options.
export function createDatabaseConfig(env, schema) {
  const url = new URL(env.DATABASE_URL);
  if (schema !== undefined && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema)) {
    throw new Error('Invalid database schema');
  }
  const options = [url.searchParams.get('options'), schema && '-c search_path=' + schema,
    '-c timezone=UTC'].filter(Boolean).join(' ');
  const hasUrlOptions = url.searchParams.has('options');
  if (hasUrlOptions) url.searchParams.set('options', options);
  return {
    connectionString: hasUrlOptions ? url.toString() : env.DATABASE_URL,
    options,
    max: env.NODE_ENV === 'production' ? 20 : 10,
    min: 0,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 10_000,
    application_name: 'jewelry-market',
  };
}
