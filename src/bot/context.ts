import type { Client } from 'discord.js';
import type { AppConfig } from '../config/env.js';
import type { Db } from '../db/client.js';
import type { Logger } from '../lib/logger.js';

/** Dependencies shared by every handler (explicit injection, no globals). */
export interface AppContext {
  db: Db;
  config: AppConfig;
  logger: Logger;
  client: Client;
}
