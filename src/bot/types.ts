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
  defer?: (interaction: ChatInputCommandInteraction) => 'ephemeral' | 'public' | false;
  /** Rendering commands get a stricter rate limit. */
  heavy?: (interaction: ChatInputCommandInteraction) => boolean;
  execute: (context: AppContext, interaction: ChatInputCommandInteraction) => Promise<void>;
  autocomplete?: (context: AppContext, interaction: AutocompleteInteraction) => Promise<void>;
}

export type ComponentInteraction = ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

/**
 * Stateless component handler. custom ids look like `cf:<prefix>:<action>:<args…>` so that
 * every button keeps working after a restart.
 */
export interface ComponentHandler {
  prefix: string;
  handle: (context: AppContext, interaction: ComponentInteraction, action: string, args: string[]) => Promise<void>;
}

export const customId = (prefix: string, action: string, ...args: (string | number)[]): string => {
  const id = ['cf', prefix, action, ...args].join(':');
  if (id.length > 100) throw new Error(`custom id too long: ${id}`);
  return id;
};
