import { randomBytes } from 'node:crypto';
import { DiscordAPIError, MessageFlags, type Interaction, type RepliableInteraction } from 'discord.js';
import { isAppError } from '../lib/errors.js';
import { handleAutocomplete } from './autocomplete.js';
import type { AppContext } from './context.js';
import { commandLimiter, renderLimiter } from './rateLimit.js';
import { replyPrivate } from './respond.js';
import type { ComponentHandler, ComponentInteraction, SlashCommand } from './types.js';
import { errorEmbed } from './ui/embeds.js';

/** Discord error codes for interactions that can no longer be answered. */
const EXPIRED_CODES = new Set([10062, 40060, 10008]);

export class InteractionRouter {
  private commands = new Map<string, SlashCommand>();
  private components = new Map<string, ComponentHandler>();

  constructor(
    private readonly context: AppContext,
    commands: SlashCommand[],
    components: ComponentHandler[],
  ) {
    for (const command of commands) this.commands.set(command.data.name, command);
    for (const component of components) {
      if (this.components.has(component.prefix)) throw new Error(`duplicate component prefix ${component.prefix}`);
      this.components.set(component.prefix, component);
    }
  }

  get commandList(): SlashCommand[] {
    return [...this.commands.values()];
  }

  async handle(interaction: Interaction): Promise<void> {
    try {
      if (interaction.isAutocomplete()) {
        const command = this.commands.get(interaction.commandName);
        await (command?.autocomplete ? command.autocomplete(this.context, interaction) : handleAutocomplete(this.context, interaction));
        return;
      }
      if (interaction.isChatInputCommand()) {
        const command = this.commands.get(interaction.commandName);
        if (!command) return;
        const heavy = command.heavy?.(interaction) ?? false;
        const wait = (heavy ? renderLimiter : commandLimiter).take(interaction.user.id);
        if (wait > 0) {
          await interaction.reply({ embeds: [errorEmbed(`Doucement ! Réessaie dans ${Math.ceil(wait / 1000)} s.`, 'Trop de commandes')], flags: MessageFlags.Ephemeral });
          return;
        }
        const mode = command.defer ? command.defer(interaction) : 'ephemeral';
        if (mode) await interaction.deferReply(mode === 'ephemeral' ? { flags: MessageFlags.Ephemeral } : {});
        this.context.logger.debug({ cmd: interaction.commandName, sub: interaction.options.getSubcommand(false), guild: interaction.guildId, user: interaction.user.id }, 'command');
        await command.execute(this.context, interaction);
        return;
      }
      if (interaction.isButton() || interaction.isAnySelectMenu() || interaction.isModalSubmit()) {
        const [namespace, prefix, action, ...args] = interaction.customId.split(':');
        if (namespace !== 'cf' || !prefix || !action) return;
        const handler = this.components.get(prefix);
        if (!handler) {
          await interaction.reply({ embeds: [errorEmbed('Ce bouton n’est plus disponible.')], flags: MessageFlags.Ephemeral });
          return;
        }
        if (commandLimiter.take(interaction.user.id) > 0) {
          await interaction.reply({ embeds: [errorEmbed('Doucement ! Réessaie dans quelques secondes.', 'Trop d’actions')], flags: MessageFlags.Ephemeral });
          return;
        }
        await handler.handle(this.context, interaction as ComponentInteraction, action, args);
      }
    } catch (error) {
      await this.fail(interaction, error);
    }
  }

  private async fail(interaction: Interaction, error: unknown): Promise<void> {
    if (error instanceof DiscordAPIError && EXPIRED_CODES.has(Number(error.code))) {
      this.context.logger.info({ code: error.code, id: interaction.id }, 'interaction expired');
      return;
    }
    if (!interaction.isRepliable()) {
      if (!isAppError(error)) this.context.logger.error({ err: error }, 'autocomplete failed');
      return;
    }
    let embed;
    if (isAppError(error)) {
      embed = errorEmbed(error.message, error.code === 'FORBIDDEN' ? 'Permission refusée' : error.code === 'NOT_FOUND' ? 'Introuvable' : error.code === 'GAME_UNAVAILABLE' ? 'Service indisponible' : 'Action impossible');
    } else {
      const reference = randomBytes(4).toString('hex');
      this.context.logger.error({ err: error, ref: reference, guild: interaction.guildId, user: interaction.user.id, type: interaction.type }, 'interaction failed');
      embed = errorEmbed(`Une erreur inattendue est survenue. Réessaie dans un instant.\nRéférence : \`${reference}\``, 'Erreur interne');
    }
    try {
      await replyPrivate(interaction as RepliableInteraction, { embeds: [embed], components: [] });
    } catch (replyError) {
      if (!(replyError instanceof DiscordAPIError && EXPIRED_CODES.has(Number(replyError.code)))) this.context.logger.warn({ err: replyError }, 'could not send error reply');
    }
  }
}
