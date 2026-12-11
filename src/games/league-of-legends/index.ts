import type { GameModuleDefinition } from '../../core/games/types.js';
import { logger } from '../../lib/logger.js';
import { DataDragon } from './api/dataDragon.js';
import { RiotClient } from './api/riotClient.js';
import { createLolCommand } from './commands/lol.js';
import { readLolConfig } from './config.js';
import { LolStatsService } from './services/stats.js';

export const leagueOfLegends: GameModuleDefinition = {
  id: 'league-of-legends',
  name: 'League of Legends',
  setup(env) {
    const config = readLolConfig(env);
    if (!config.ok) return { status: 'disabled', reason: `configuration invalide (${config.reason})` };
    if (!config.value.enabled) return { status: 'disabled', reason: 'LOL_ENABLED=false' };
    if (!config.value.apiKey) return { status: 'disabled', reason: 'RIOT_API_KEY manquante' };

    const log = logger.child({ game: 'league-of-legends' });
    const service = new LolStatsService(new RiotClient({ apiKey: config.value.apiKey, rateLimits: config.value.rateLimits }), new DataDragon(), log);
    return { status: 'enabled', commands: [createLolCommand(service, config.value.defaultPlatform)] };
  },
};
