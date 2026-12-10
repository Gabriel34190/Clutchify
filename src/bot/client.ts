import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, Events, GatewayIntentBits, Options } from 'discord.js';
import { BRAND } from '../cards/theme.js';
import type { Db } from '../db/client.js';
import type { AppConfig } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import { ensureGuild, markGuildLeft } from '../services/guilds.js';
import type { AppContext } from './context.js';
import { findWelcomeChannel } from './discord.js';
import { COMMANDS, COMPONENTS } from './registry.js';
import { InteractionRouter } from './router.js';
import { cid } from './types.js';
import { brandEmbed } from './ui/embeds.js';

/**
 * Discord client. Only the non-privileged `Guilds` intent is used: Clutchify works with
 * interactions and never reads message content or member lists.
 */
export function createBot(deps: { db: Db; config: AppConfig; logger: Logger }): { client: Client; ctx: AppContext } {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    makeCache: Options.cacheWithLimits({ MessageManager: 0, GuildMemberManager: { maxSize: 200, keepOverLimit: (m) => m.id === m.client.user.id } }),
    allowedMentions: { parse: [], repliedUser: false },
  });
  const ctx: AppContext = { ...deps, client };
  const router = new InteractionRouter(ctx, COMMANDS, COMPONENTS);

  client.once(Events.ClientReady, (c) => {
    deps.logger.info({ user: c.user.tag, guilds: c.guilds.cache.size }, 'Clutchify connecté');
    c.user.setActivity(`${BRAND.slogan} · /help`);
  });

  client.on(Events.InteractionCreate, (i) => void router.handle(i));

  client.on(Events.GuildCreate, async (guild) => {
    try {
      const g = await ensureGuild(deps.db, guild.id, deps.config.DEFAULT_TIMEZONE);
      deps.logger.info({ guild: guild.id }, 'bot ajouté à un serveur');
      if (g.setupCompleted) return;
      const channel = findWelcomeChannel(guild);
      await channel?.send({
        embeds: [
          brandEmbed()
            .setTitle(`⚡ Merci d’avoir ajouté ${BRAND.name} !`)
            .setDescription(`**${BRAND.slogan}**\n\nUn administrateur peut lancer la configuration guidée (2 minutes) avec le bouton ci-dessous ou la commande \`/setup\`.\n\nAide : \`/help\``),
        ],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(cid('setup', 'step', 1)).setLabel('Lancer la configuration').setEmoji('🚀').setStyle(ButtonStyle.Primary))],
      });
    } catch (e) {
      deps.logger.warn({ err: e, guild: guild.id }, 'welcome failed');
    }
  });

  client.on(Events.GuildDelete, async (guild) => {
    if (!guild.available) return; // outage, not a removal
    await markGuildLeft(deps.db, guild.id).catch((e) => deps.logger.error({ err: e }, 'markGuildLeft failed'));
    deps.logger.info({ guild: guild.id }, 'bot retiré d’un serveur (données purgées après la période de rétention)');
  });

  client.on(Events.Error, (e) => deps.logger.error({ err: e }, 'discord client error'));
  client.on(Events.Warn, (m) => deps.logger.warn(m));
  client.rest.on('rateLimited', (info) => deps.logger.warn({ route: info.route, retryAfter: info.retryAfter }, 'rate limited by Discord'));

  return { client, ctx };
}
