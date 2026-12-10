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
import { customId } from './types.js';
import { brandEmbed } from './ui/embeds.js';

/**
 * Discord client. Only the non-privileged `Guilds` intent is used: Clutchify works with
 * interactions and never reads message content or member lists.
 */
export function createBot(dependencies: { db: Db; config: AppConfig; logger: Logger }): { client: Client; context: AppContext } {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
    makeCache: Options.cacheWithLimits({ MessageManager: 0, GuildMemberManager: { maxSize: 200, keepOverLimit: (member) => member.id === member.client.user.id } }),
    allowedMentions: { parse: [], repliedUser: false },
  });
  const context: AppContext = { ...dependencies, client };
  const router = new InteractionRouter(context, COMMANDS, COMPONENTS);

  client.once(Events.ClientReady, (readyClient) => {
    dependencies.logger.info({ user: readyClient.user.tag, guilds: readyClient.guilds.cache.size }, 'Clutchify connecté');
    readyClient.user.setActivity(`${BRAND.slogan} · /help`);
  });

  client.on(Events.InteractionCreate, (interaction) => void router.handle(interaction));

  client.on(Events.GuildCreate, async (guild) => {
    try {
      const guildSettings = await ensureGuild(dependencies.db, guild.id, dependencies.config.DEFAULT_TIMEZONE);
      dependencies.logger.info({ guild: guild.id }, 'bot ajouté à un serveur');
      if (guildSettings.setupCompleted) return;
      const channel = findWelcomeChannel(guild);
      await channel?.send({
        embeds: [
          brandEmbed()
            .setTitle(`⚡ Merci d’avoir ajouté ${BRAND.name} !`)
            .setDescription(`**${BRAND.slogan}**\n\nUn administrateur peut lancer la configuration guidée (2 minutes) avec le bouton ci-dessous ou la commande \`/setup\`.\n\nAide : \`/help\``),
        ],
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(customId('setup', 'step', 1)).setLabel('Lancer la configuration').setEmoji('🚀').setStyle(ButtonStyle.Primary))],
      });
    } catch (error) {
      dependencies.logger.warn({ err: error, guild: guild.id }, 'welcome failed');
    }
  });

  client.on(Events.GuildDelete, async (guild) => {
    if (!guild.available) return; // outage, not a removal
    await markGuildLeft(dependencies.db, guild.id).catch((error) => dependencies.logger.error({ err: error }, 'markGuildLeft failed'));
    dependencies.logger.info({ guild: guild.id }, 'bot retiré d’un serveur (données purgées après la période de rétention)');
  });

  client.on(Events.Error, (error) => dependencies.logger.error({ err: error }, 'discord client error'));
  client.on(Events.Warn, (message) => dependencies.logger.warn(message));
  client.rest.on('rateLimited', (info) => dependencies.logger.warn({ route: info.route, retryAfter: info.retryAfter }, 'rate limited by Discord'));

  return { client, context };
}
