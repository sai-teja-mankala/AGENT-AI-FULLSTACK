export function validateEnv(config: Record<string, unknown>): Record<string, unknown> {
  const missing: string[] = [];

  const required = ['PORT', 'RABBITMQ_URL', 'FRONTEND_URL', 'INTERNAL_API_SECRET'];
  for (const key of required) {
    const val = config[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      missing.push(key);
    }
  }

  const hasDatabaseUrl =
    typeof config.DATABASE_URL === 'string' && config.DATABASE_URL.trim().length > 0;
  const hasDiscreteDb =
    typeof config.DB_HOST === 'string' &&
    config.DB_HOST.trim().length > 0 &&
    typeof config.DB_NAME === 'string' &&
    config.DB_NAME.trim().length > 0 &&
    (typeof config.DB_USERNAME === 'string' || typeof config.DB_USER === 'string');

  if (!hasDatabaseUrl && !hasDiscreteDb) {
    missing.push('DATABASE_URL (or DB_HOST, DB_USERNAME, DB_NAME)');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables in Nest-Backend: ${missing.join(', ')}`,
    );
  }

  return config;
}
