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
export function loadGameModules(defs: GameModuleDefinition[], env: NodeJS.ProcessEnv = process.env): LoadedGames {
  const out: LoadedGames = { commands: [], components: [], statuses: [] };
  const seenCommands = new Set<string>();

  for (const def of defs) {
    const log = logger.child({ game: def.id });
    try {
      const setup = def.setup(env);
      if (setup.status === 'disabled') {
        log.info({ reason: setup.reason }, 'module de jeu désactivé');
        out.statuses.push({ id: def.id, name: def.name, enabled: false, reason: setup.reason });
        continue;
      }
      const names = setup.commands.map((c) => c.data.name);
      const clash = names.find((n) => seenCommands.has(n));
      if (clash) throw new Error(`commande /${clash} déjà déclarée par un autre module`);
      names.forEach((n) => seenCommands.add(n));
      out.commands.push(...setup.commands);
      out.components.push(...(setup.components ?? []));
      out.statuses.push({ id: def.id, name: def.name, enabled: true });
      log.debug({ commands: names }, 'module de jeu chargé');
    } catch (err) {
      log.error({ err }, 'échec du chargement du module de jeu');
      out.statuses.push({ id: def.id, name: def.name, enabled: false, reason: (err as Error).message });
    }
  }
  return out;
}
