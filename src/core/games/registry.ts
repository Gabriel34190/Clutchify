import type { ComponentHandler, SlashCommand } from '../../bot/types.js';
import { logger } from '../../lib/logger.js';
import type { GameModuleDefinition } from './types.js';

export interface GameModuleStatus {
  id: string;
  name: string;
  enabled: boolean;
  reason?: string;
}

export interface LoadedGames {
  commands: SlashCommand[];
  components: ComponentHandler[];
  statuses: GameModuleStatus[];
}

/**
 * Sets up every game module independently. A module that is disabled, misconfigured or
 * throws during setup is skipped and logged: it never prevents the others (or the rest of
 * the bot) from starting.
 */
export function loadGameModules(definitions: GameModuleDefinition[], env: NodeJS.ProcessEnv = process.env): LoadedGames {
  const loaded: LoadedGames = { commands: [], components: [], statuses: [] };
  const seenCommands = new Set<string>();

  for (const definition of definitions) {
    const log = logger.child({ game: definition.id });
    try {
      const setup = definition.setup(env);
      if (setup.status === 'disabled') {
        log.info({ reason: setup.reason }, 'module de jeu désactivé');
        loaded.statuses.push({ id: definition.id, name: definition.name, enabled: false, reason: setup.reason });
        continue;
      }
      const names = setup.commands.map((command) => command.data.name);
      const clash = names.find((name) => seenCommands.has(name));
      if (clash) throw new Error(`commande /${clash} déjà déclarée par un autre module`);
      names.forEach((name) => seenCommands.add(name));
      loaded.commands.push(...setup.commands);
      loaded.components.push(...(setup.components ?? []));
      loaded.statuses.push({ id: definition.id, name: definition.name, enabled: true });
      log.debug({ commands: names }, 'module de jeu chargé');
    } catch (error) {
      log.error({ err: error }, 'échec du chargement du module de jeu');
      loaded.statuses.push({ id: definition.id, name: definition.name, enabled: false, reason: (error as Error).message });
    }
  }
  return loaded;
}
