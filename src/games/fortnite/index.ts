/**
 * File: index.ts
 * Description: Entry point of the Fortnite stats module.
 * Responsibilities:
 * - Read the module configuration and disable the module when it cannot run.
 * - Wire the fortnite-api.com client, the stats service and the /fortnite command together.
 * Only players whose stats are public can be looked up; replies are labelled "non officiel".
 */
import type { GameModuleDefinition } from '../../core/games/types.js';
import { logger } from '../../lib/logger.js';
import { FortniteApiClient } from './api/fortniteApiClient.js';
import { createFortniteCommand } from './commands/fortnite.js';
import { readFortniteConfig } from './config.js';
import { FortniteStatsService } from './services/stats.js';

export const fortnite: GameModuleDefinition = {
  id: 'fortnite',
  name: 'Fortnite',
  setup(env) {
    const config = readFortniteConfig(env);
    if (!config.ok) return { status: 'disabled', reason: `configuration invalide (${config.reason})` };
    if (!config.value.enabled) return { status: 'disabled', reason: 'FORTNITE_ENABLED=false' };
    if (!config.value.apiKey) return { status: 'disabled', reason: 'FORTNITE_API_KEY manquante' };

    const log = logger.child({ game: 'fortnite' });
    const client = new FortniteApiClient({ apiKey: config.value.apiKey, rateLimits: config.value.rateLimits });
    return { status: 'enabled', commands: [createFortniteCommand(new FortniteStatsService(client, log))] };
  },
};
