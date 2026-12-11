import { achievementsCommand } from './commands/achievements.js';
import { adminCommand } from './commands/admin.js';
import { configCommand, configComponents } from './commands/config.js';
import { eventCommand, eventComponents } from './commands/event.js';
import { helpCommand, helpComponents } from './commands/help.js';
import { leaderboardCommand } from './commands/leaderboard.js';
import { matchCommand } from './commands/match.js';
import { playerCommand } from './commands/player.js';
import { privacyCommand, privacyComponents } from './commands/privacy.js';
import { setupCommand, setupComponents } from './commands/setup.js';
import { teamCommand, teamComponents } from './commands/team.js';
import { bracketStyleComponents } from './views/bracketStylePanel.js';
import { liveComponents, matchReportComponents, mvpComponents, tournamentCommand, tournamentComponents } from './commands/tournament.js';
import { loadGameModules } from '../core/games/registry.js';
import { GAME_MODULES } from '../games/index.js';
import type { ComponentHandler, SlashCommand } from './types.js';
import { cardComponents } from './views/cardShare.js';
import { roundScoreComponents } from './views/roundScorePanel.js';
import { organizerRegistrationComponents } from './views/organizerRegistration.js';

/** Game stats modules (src/games): only the enabled ones register commands. */
export const GAMES = loadGameModules(GAME_MODULES);

export const COMMANDS: SlashCommand[] = [
  helpCommand,
  setupCommand,
  configCommand,
  teamCommand,
  playerCommand,
  tournamentCommand,
  matchCommand,
  eventCommand,
  leaderboardCommand,
  achievementsCommand,
  privacyCommand,
  adminCommand,
  ...GAMES.commands,
];

export const COMPONENTS: ComponentHandler[] = [
  helpComponents,
  setupComponents,
  configComponents,
  teamComponents,
  cardComponents,
  tournamentComponents,
  matchReportComponents,
  liveComponents,
  roundScoreComponents,
  organizerRegistrationComponents,
  bracketStyleComponents,
  mvpComponents,
  eventComponents,
  privacyComponents,
  ...GAMES.components,
];
