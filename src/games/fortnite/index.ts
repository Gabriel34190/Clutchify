import type { GameModuleDefinition } from '../../core/games/types.js';
import { logger } from '../../lib/logger.js';
import { FortniteApiClient } from './api/fortniteApiClient.js';
import { createFortniteCommand } from './commands/fortnite.js';
import { readFortniteConfig } from './config.js';
import { FortniteStatsService } from './services/stats.js';

/**
 * Fortnite stats via fortnite-api.com (unofficial; Epic has no public stats API). Only
 * players whose stats are public can be looked up. Replies are labelled "non officiel".
 */
export const fortnite: GameModuleDefinition = {
  id: 'fortnite',
  name: 'Fortnite',
  setup(env) {
    const cfg = readFortniteConfig(env);
    if (!cfg.ok) return { status: 'disabled', reason: `configuration invalide (${cfg.reason})` };
    if (!cfg.value.enabled) return { status: 'disabled', reason: 'FORTNITE_ENABLED=false' };
    if (!cfg.value.apiKey) return { status: 'disabled', reason: 'FORTNITE_API_KEY manquante' };

    const log = logger.child({ game: 'fortnite' });
    const service = new FortniteStatsService(new FortniteApiClient({ apiKey: cfg.value.apiKey, rateLimits: cfg.value.rateLimits }), log);
    return { status: 'enabled', commands: [createFortniteCommand(service)] };
  },
};
