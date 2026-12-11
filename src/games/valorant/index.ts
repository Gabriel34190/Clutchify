/**
 * File: index.ts
 * Description: Entry point of the VALORANT stats module.
 * Responsibilities:
 * - Read the module configuration and disable the module when it cannot run.
 * - Wire the HenrikDev client, the stats service and the /valorant command together.
 * Data comes from the unofficial HenrikDev API; replies are labelled "non officiel".
 */
import type { GameModuleDefinition } from '../../core/games/types.js';
import { logger } from '../../lib/logger.js';
import { HenrikClient } from './api/henrikClient.js';
import { createValorantCommand } from './commands/valorant.js';
import { readValorantConfig } from './config.js';
import { ValorantStatsService } from './services/stats.js';

export const valorant: GameModuleDefinition = {
  id: 'valorant',
  name: 'VALORANT',
  setup(env) {
    const config = readValorantConfig(env);
    if (!config.ok) return { status: 'disabled', reason: `configuration invalide (${config.reason})` };
    if (!config.value.enabled) return { status: 'disabled', reason: 'VALORANT_ENABLED=false' };
    if (!config.value.apiKey) return { status: 'disabled', reason: 'HENRIKDEV_API_KEY manquante' };

    const log = logger.child({ game: 'valorant' });
    const client = new HenrikClient({ apiKey: config.value.apiKey, rateLimits: config.value.rateLimits });
    return { status: 'enabled', commands: [createValorantCommand(new ValorantStatsService(client, log))] };
  },
};
