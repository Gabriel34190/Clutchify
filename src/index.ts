import { config, requireConfig } from './config/env.js';
import { createApiServer } from './api/server.js';
import { createBot } from './bot/client.js';
import { createDb, runMigrations } from './db/client.js';
import { logger } from './lib/logger.js';
import { startScheduler } from './scheduler/index.js';

/** Process entry point: database → migrations → Discord bot → scheduler → optional API. */
async function main(): Promise<void> {
  requireConfig('DISCORD_TOKEN');
  if (config.API_ENABLED) requireConfig('API_TOKEN');

  const handle = await createDb(config.DATABASE_URL, { ssl: config.DATABASE_SSL });
  await runMigrations(handle);
  logger.info({ db: handle.kind }, 'base de données prête');

  const { client, context } = createBot({ db: handle.db, config, logger });
  let stopScheduler: (() => void) | undefined;
  client.once('clientReady', () => {
    stopScheduler = startScheduler(context);
  });

  const api = config.API_ENABLED ? createApiServer({ db: handle.db, token: config.API_TOKEN, logger }) : null;
  api?.listen(config.API_PORT, config.API_HOST, () => logger.info({ port: config.API_PORT }, 'API HTTP démarrée'));

  await client.login(config.DISCORD_TOKEN);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'arrêt en cours');
    stopScheduler?.();
    api?.close();
    await client.destroy();
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (error) => logger.error({ err: error }, 'unhandled rejection'));
}

main().catch((error) => {
  logger.fatal({ err: error }, 'échec du démarrage');
  process.exit(1);
});
