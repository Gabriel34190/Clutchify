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
    private readonly ctx: AppContext,
    commands: SlashCommand[],
    components: ComponentHandler[],
  ) {
    for (const c of commands) this.commands.set(c.data.name, c);
    for (const h of components) {
      if (this.components.has(h.prefix)) throw new Error(`duplicate component prefix ${h.prefix}`);
      this.components.set(h.prefix, h);
    }
  }

  get commandList(): SlashCommand[] {
    return [...this.commands.values()];
  }

  async handle(i: Interaction): Promise<void> {
    try {
      if (i.isAutocomplete()) {
        const cmd = this.commands.get(i.commandName);
        await (cmd?.autocomplete ? cmd.autocomplete(this.ctx, i) : handleAutocomplete(this.ctx, i));
        return;
      }
      if (i.isChatInputCommand()) {
        const cmd = this.commands.get(i.commandName);
        if (!cmd) return;
        const heavy = cmd.heavy?.(i) ?? false;
        const wait = (heavy ? renderLimiter : commandLimiter).take(i.user.id);
        if (wait > 0) {
          await i.reply({ embeds: [errorEmbed(`Doucement ! Réessaie dans ${Math.ceil(wait / 1000)} s.`, 'Trop de commandes')], flags: MessageFlags.Ephemeral });
          return;
        }
        const mode = cmd.defer ? cmd.defer(i) : 'ephemeral';
        if (mode) await i.deferReply(mode === 'ephemeral' ? { flags: MessageFlags.Ephemeral } : {});
        this.ctx.logger.debug({ cmd: i.commandName, sub: i.options.getSubcommand(false), guild: i.guildId, user: i.user.id }, 'command');
        await cmd.execute(this.ctx, i);
        return;
      }
      if (i.isButton() || i.isAnySelectMenu() || i.isModalSubmit()) {
        const [ns, prefix, action, ...args] = i.customId.split(':');
        if (ns !== 'cf' || !prefix || !action) return;
        const handler = this.components.get(prefix);
        if (!handler) {
          await i.reply({ embeds: [errorEmbed('Ce bouton n’est plus disponible.')], flags: MessageFlags.Ephemeral });
          return;
        }
        if (commandLimiter.take(i.user.id) > 0) {
          await i.reply({ embeds: [errorEmbed('Doucement ! Réessaie dans quelques secondes.', 'Trop d’actions')], flags: MessageFlags.Ephemeral });
          return;
        }
        await handler.handle(this.ctx, i as ComponentInteraction, action, args);
      }
    } catch (e) {
      await this.fail(i, e);
    }
  }

  private async fail(i: Interaction, e: unknown): Promise<void> {
    if (e instanceof DiscordAPIError && EXPIRED_CODES.has(Number(e.code))) {
      this.ctx.logger.info({ code: e.code, id: i.id }, 'interaction expired');
      return;
    }
    if (!i.isRepliable()) {
      if (!isAppError(e)) this.ctx.logger.error({ err: e }, 'autocomplete failed');
      return;
    }
    let embed;
    if (isAppError(e)) {
      embed = errorEmbed(e.message, e.code === 'FORBIDDEN' ? 'Permission refusée' : e.code === 'NOT_FOUND' ? 'Introuvable' : e.code === 'GAME_UNAVAILABLE' ? 'Service indisponible' : 'Action impossible');
    } else {
      const ref = randomBytes(4).toString('hex');
      this.ctx.logger.error({ err: e, ref, guild: i.guildId, user: i.user.id, type: i.type }, 'interaction failed');
      embed = errorEmbed(`Une erreur inattendue est survenue. Réessaie dans un instant.\nRéférence : \`${ref}\``, 'Erreur interne');
    }
    try {
      await replyPrivate(i as RepliableInteraction, { embeds: [embed], components: [] });
    } catch (err) {
      if (!(err instanceof DiscordAPIError && EXPIRED_CODES.has(Number(err.code)))) this.ctx.logger.warn({ err }, 'could not send error reply');
    }
  }
}
