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
import { liveComponents, matchReportComponents, mvpComponents, tournamentCommand, tournamentComponents } from './commands/tournament.js';
import type { ComponentHandler, SlashCommand } from './types.js';
import { cardComponents } from './views/cardShare.js';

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
  mvpComponents,
  eventComponents,
  privacyComponents,
];
