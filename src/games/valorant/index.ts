import type { GameModuleDefinition } from '../../core/games/types.js';
import { logger } from '../../lib/logger.js';
import { HenrikClient } from './api/henrikClient.js';
import { createValorantCommand } from './commands/valorant.js';
import { readValorantConfig } from './config.js';
import { ValorantStatsService } from './services/stats.js';

/**
 * VALORANT stats via the unofficial HenrikDev API: Riot's VALORANT API is reserved to
 * production keys with player opt-in (RSO). Replies are labelled "non officiel".
 */
export const valorant: GameModuleDefinition = {
  id: 'valorant',
  name: 'VALORANT',
  setup(env) {
    const cfg = readValorantConfig(env);
    if (!cfg.ok) return { status: 'disabled', reason: `configuration invalide (${cfg.reason})` };
    if (!cfg.value.enabled) return { status: 'disabled', reason: 'VALORANT_ENABLED=false' };
    if (!cfg.value.apiKey) return { status: 'disabled', reason: 'HENRIKDEV_API_KEY manquante' };

    const log = logger.child({ game: 'valorant' });
    const service = new ValorantStatsService(new HenrikClient({ apiKey: cfg.value.apiKey, rateLimits: cfg.value.rateLimits }), log);
    return { status: 'enabled', commands: [createValorantCommand(service)] };
  },
};
