import type { ComponentHandler, SlashCommand } from '../../bot/types.js';

/**
 * Contract between the bot and a game module (src/games/<game>/). The bot only knows this
 * interface: it never imports a game's internals, and games never import each other.
 */
export interface GameModuleDefinition {
  /** Folder name, e.g. "league-of-legends". */
  id: string;
  /** Display name, e.g. "League of Legends". */
  name: string;
  /**
   * Reads the module's own configuration and builds its commands. Returns `disabled` with a
   * human-readable reason when the module cannot or should not run (missing key, flag off).
   * May throw: the registry catches it and disables only this module.
   */
  setup(env: NodeJS.ProcessEnv): GameModuleSetup;
}

export type GameModuleSetup =
  | { status: 'enabled'; commands: SlashCommand[]; components?: ComponentHandler[] }
  | { status: 'disabled'; reason: string };

/**
 * Normalised stats, shared by every game so that all `/<game> stats` replies look alike.
 * Only values actually returned by the API go in here: nothing is estimated or invented.
 */
export interface PlayerStats {
  game: { id: string; name: string; color: number; emoji?: string };
  player: { name: string; level?: number; avatarUrl?: string; profileUrl?: string; subtitle?: string };
  rank?: { label: string; detail?: string; iconUrl?: string };
  sections: StatsSection[];
  source: StatsSource;
}

export interface StatsSection {
  title: string;
  lines: { label: string; value: string }[];
  inline?: boolean;
}

export interface StatsSource {
  name: string;
  official: boolean;
  /** Legal notice required by some providers (shown in the footer). */
  disclaimer?: string;
}
