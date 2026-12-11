import type { GameModuleDefinition } from '../core/games/types.js';
import { counterStrike2 } from './counter-strike-2/index.js';
import { fortnite } from './fortnite/index.js';
import { leagueOfLegends } from './league-of-legends/index.js';
import { valorant } from './valorant/index.js';

/**
 * The game modules Clutchify knows about. Adding a game = creating src/games/<game>/ and
 * adding one line here. Each module is enabled or disabled by its own environment variables
 * (see .env.example).
 */
export const GAME_MODULES: GameModuleDefinition[] = [
  leagueOfLegends,
  counterStrike2,
  valorant,
  fortnite,
];
