import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { buildStatsEmbed } from '../../../core/games/statsEmbed.js';
import { reply } from '../../../bot/respond.js';
import type { SlashCommand } from '../../../bot/types.js';
import type { LolStatsService } from '../services/stats.js';
import { isPlatform, PLATFORM_CHOICES, type Platform } from '../utils/regions.js';
import { parseRiotId } from '../utils/riotId.js';

export function buildLolCommandData() {
  return new SlashCommandBuilder()
    .setName('lol')
    .setDescription('Statistiques League of Legends (API officielle Riot Games)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('stats')
        .setDescription('Rang, victoires et meilleurs champions d’un joueur')
        .addStringOption((option) => option.setName('riot_id').setDescription('Riot ID, par exemple Faker#KR1').setRequired(true).setMaxLength(50))
        .addStringOption((option) => option.setName('region').setDescription('Serveur du joueur').addChoices(...PLATFORM_CHOICES)),
    );
}

export function createLolCommand(service: LolStatsService, defaultPlatform: Platform): SlashCommand {
  return {
    data: buildLolCommandData(),
    defer: () => 'public',
    execute: async (_context, interaction) => {
      // Single subcommand today ("stats"); the structure leaves room for more.
      const riotId = parseRiotId(interaction.options.getString('riot_id', true));
      const region = interaction.options.getString('region');
      const platform = region && isPlatform(region) ? region : defaultPlatform;
      const stats = await service.getPlayerStats(riotId, platform);
      await reply(interaction, { embeds: [buildStatsEmbed(stats)] });
    },
  };
}
