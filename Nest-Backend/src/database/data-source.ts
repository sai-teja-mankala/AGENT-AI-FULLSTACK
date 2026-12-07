import 'reflect-metadata';
import * as path from 'path';
import * as fs from 'fs';
import { DataSource, DataSourceOptions } from 'typeorm';

function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), 'Nest-Backend', '.env'),
  ];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
    break;
  }
}

export function buildTypeOrmOptions(env: Record<string, string | undefined> = process.env): DataSourceOptions {
  const sslEnabled = (env.DATABASE_SSL || 'false').toLowerCase() === 'true';
  const sslConfig = sslEnabled ? { rejectUnauthorized: false } : false;

  const base: Partial<DataSourceOptions> = {
    type: 'postgres',
    ssl: sslConfig,
    entities: [],
    migrations: [path.join(__dirname, 'migrations', '*{.ts,.js}')],
    synchronize: false,
    logging: (env.NODE_ENV || 'development') === 'development' ? ['error', 'warn'] : ['error'],
  };

  if (env.DATABASE_URL && env.DATABASE_URL.trim().length > 0) {
    return {
      ...base,
      url: env.DATABASE_URL.trim(),
    } as DataSourceOptions;
  }

  return {
    ...base,
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT || 5432),
    username: env.DB_USERNAME || env.DB_USER || 'postgres',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'assessment_db',
  } as DataSourceOptions;
}

loadDotEnvIfPresent();

export const AppDataSource = new DataSource(buildTypeOrmOptions(process.env));
export default AppDataSource;
