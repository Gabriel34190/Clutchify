import type {
  AutocompleteInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  ModalSubmitInteraction,
  SharedSlashCommand,
  AnySelectMenuInteraction,
} from 'discord.js';
import type { AppContext } from './context.js';

export interface SlashCommand {
  data: SharedSlashCommand;
  /**
   * How the router acknowledges the interaction before running the handler.
   * Return `false` from `defer` for commands that open a modal (must be the first response).
   */
  defer?: (i: ChatInputCommandInteraction) => 'ephemeral' | 'public' | false;
  /** Rendering commands get a stricter rate limit. */
  heavy?: (i: ChatInputCommandInteraction) => boolean;
  execute: (ctx: AppContext, i: ChatInputCommandInteraction) => Promise<void>;
  autocomplete?: (ctx: AppContext, i: AutocompleteInteraction) => Promise<void>;
}

export type ComponentInteraction = ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

/**
 * Stateless component handler. custom ids look like `cf:<prefix>:<action>:<args…>` so that
 * every button keeps working after a restart.
 */
export interface ComponentHandler {
  prefix: string;
  handle: (ctx: AppContext, i: ComponentInteraction, action: string, args: string[]) => Promise<void>;
}

export const cid = (prefix: string, action: string, ...args: (string | number)[]): string => {
  const id = ['cf', prefix, action, ...args].join(':');
  if (id.length > 100) throw new Error(`custom id too long: ${id}`);
  return id;
};
