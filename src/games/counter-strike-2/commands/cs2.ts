import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { reply } from '../../../bot/respond.js';
import type { SlashCommand } from '../../../bot/types.js';
import { buildStatsEmbed } from '../../../core/games/statsEmbed.js';
import type { Cs2StatsService } from '../services/stats.js';
import { parsePlayerQuery } from '../utils/playerQuery.js';

export function buildCs2CommandData() {
  return new SlashCommandBuilder()
    .setName('cs2')
    .setDescription('Statistiques Counter-Strike 2 (via FACEIT)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('stats')
        .setDescription('Niveau, Elo et statistiques FACEIT d’un joueur CS2')
        .addStringOption((option) =>
          option.setName('joueur').setDescription('Pseudo FACEIT, SteamID64 ou lien steamcommunity.com/profiles/…').setRequired(true).setMaxLength(100),
        ),
    );
}

export function createCs2Command(service: Cs2StatsService): SlashCommand {
  return {
    data: buildCs2CommandData(),
    defer: () => 'public',
    execute: async (_context, interaction) => {
      const stats = await service.getPlayerStats(parsePlayerQuery(interaction.options.getString('joueur', true)));
      await reply(interaction, { embeds: [buildStatsEmbed(stats)] });
    },
  };
}
