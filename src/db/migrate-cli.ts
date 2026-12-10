import { config } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { createDb, runMigrations } from './client.js';

const handle = await createDb(config.DATABASE_URL, { ssl: config.DATABASE_SSL });
try {
  await runMigrations(handle);
  logger.info('Migrations appliquées.');
} finally {
  await handle.close();
}
