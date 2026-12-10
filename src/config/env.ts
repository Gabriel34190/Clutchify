import { existsSync } from 'node:fs';
import { z } from 'zod';

/**
 * Centralised configuration. Every environment variable is read and validated here,
 * nowhere else. Secrets never appear in code: they come from the environment or `.env`.
 */
if (existsSync('.env') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env');
}

const csv = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

const bool = z
  .string()
  .default('false')
  .transform((value) => ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()));

const optionalUrl = z
  .string()
  .default('')
  .transform((value) => (value.trim() === '' ? undefined : value.trim()))
  .pipe(z.url().optional());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DISCORD_TOKEN: z.string().default(''),
  DISCORD_CLIENT_ID: z.string().default(''),
  DISCORD_DEV_GUILD_ID: z.string().default(''),
  BOT_OWNER_IDS: csv,
  DATABASE_URL: z.string().min(1).default('pglite:./data/pglite'),
  DATABASE_SSL: bool,
  API_ENABLED: bool,
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_HOST: z.string().default('0.0.0.0'),
  API_TOKEN: z.string().default(''),
  DEFAULT_TIMEZONE: z.string().default('Europe/Paris'),
  /** Folder where each tournament's CSV + JSON files are kept up to date (empty = disabled). */
  TOURNAMENT_FILES_DIR: z.string().default('./data/tournaments'),
  TERMS_URL: optionalUrl,
  PRIVACY_URL: optionalUrl,
  SUPPORT_URL: optionalUrl,
});

export type AppConfig = z.infer<typeof schema>;

function load(): AppConfig {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
    throw new Error(`Configuration invalide :\n${issues}`);
  }
  return parsed.data;
}

export const config: AppConfig = load();

/** Throws a clear error if a variable needed by the current process is missing. */
export function requireConfig<K extends keyof AppConfig>(...keys: K[]): void {
  const missing = keys.filter((key) => {
    const value = config[key];
    return value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
  });
  if (missing.length > 0) {
    throw new Error(`Variables d'environnement manquantes : ${missing.join(', ')} (voir .env.example)`);
  }
}
