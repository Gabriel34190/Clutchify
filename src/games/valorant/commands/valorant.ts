/**
 * File: valorant.ts
 * Description: The /valorant Discord command.
 * Responsibilities:
 * - Declare the command and its options (Riot ID, region, platform).
 * - Validate input and delegate to ValorantStatsService; no business logic here.
 * - Reply with the shared stats embed.
 */
import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { reply } from '../../../bot/respond.js';
import type { SlashCommand } from '../../../bot/types.js';
import { buildStatsEmbed } from '../../../core/games/statsEmbed.js';
import type { ValorantStatsService } from '../services/stats.js';
import { AFFINITY_CHOICES, isAffinity, type ValorantPlatform } from '../utils/regions.js';
import { parseRiotId } from '../utils/riotId.js';

export function buildValorantCommandData() {
  return new SlashCommandBuilder()
    .setName('valorant')
    .setDescription('Statistiques VALORANT (API non officielle HenrikDev)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('stats')
        .setDescription('Rang, RR et meilleur rang d’un joueur')
        .addStringOption((option) => option.setName('riot_id').setDescription('Riot ID, par exemple TenZ#0505').setRequired(true).setMaxLength(50))
        .addStringOption((option) => option.setName('region').setDescription('Région (détectée automatiquement sinon)').addChoices(...AFFINITY_CHOICES))
        .addStringOption((option) =>
          option.setName('plateforme').setDescription('PC par défaut').addChoices({ name: 'PC', value: 'pc' }, { name: 'Console', value: 'console' }),
        ),
    );
}

export function createValorantCommand(service: ValorantStatsService): SlashCommand {
  return {
    data: buildValorantCommandData(),
    defer: () => 'public',
    execute: async (_context, interaction) => {
      const id = parseRiotId(interaction.options.getString('riot_id', true));
      const region = interaction.options.getString('region');
      const platform = (interaction.options.getString('plateforme') ?? 'pc') as ValorantPlatform;
      const stats = await service.getPlayerStats({ id, platform, region: region && isAffinity(region) ? region : undefined });
      await reply(interaction, { embeds: [buildStatsEmbed(stats)] });
    },
  };
}
