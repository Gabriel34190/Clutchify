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
    const cfg = readLolConfig(env);
    if (!cfg.ok) return { status: 'disabled', reason: `configuration invalide (${cfg.reason})` };
    if (!cfg.value.enabled) return { status: 'disabled', reason: 'LOL_ENABLED=false' };
    if (!cfg.value.apiKey) return { status: 'disabled', reason: 'RIOT_API_KEY manquante' };

    const log = logger.child({ game: 'league-of-legends' });
    const service = new LolStatsService(new RiotClient({ apiKey: cfg.value.apiKey, rateLimits: cfg.value.rateLimits }), new DataDragon(), log);
    return { status: 'enabled', commands: [createLolCommand(service, cfg.value.defaultPlatform)] };
  },
};
