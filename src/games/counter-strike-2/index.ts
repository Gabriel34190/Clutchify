import type { GameModuleDefinition } from '../../core/games/types.js';
import { logger } from '../../lib/logger.js';
import { FaceitClient } from './api/faceitClient.js';
import { createCs2Command } from './commands/cs2.js';
import { readCs2Config } from './config.js';
import { Cs2StatsService } from './services/stats.js';

/**
 * CS2 stats come from FACEIT (official API, players with a FACEIT account). Valve exposes no
 * API for Premier rating or matchmaking ranks.
 */
export const counterStrike2: GameModuleDefinition = {
  id: 'counter-strike-2',
  name: 'Counter-Strike 2',
  setup(env) {
    const config = readCs2Config(env);
    if (!config.ok) return { status: 'disabled', reason: `configuration invalide (${config.reason})` };
    if (!config.value.enabled) return { status: 'disabled', reason: 'CS2_ENABLED=false' };
    if (!config.value.faceitApiKey) return { status: 'disabled', reason: 'FACEIT_API_KEY manquante' };

    const log = logger.child({ game: 'counter-strike-2' });
    const service = new Cs2StatsService(new FaceitClient({ apiKey: config.value.faceitApiKey, rateLimits: config.value.rateLimits }), log);
    return { status: 'enabled', commands: [createCs2Command(service)] };
  },
};
