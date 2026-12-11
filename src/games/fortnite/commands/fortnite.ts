/**
 * File: fortnite.ts
 * Description: The /fortnite Discord command.
 * Responsibilities:
 * - Declare the command and its options (player, account type, time window).
 * - Validate input and delegate to FortniteStatsService; no business logic here.
 * - Reply with the shared stats embed.
 */
import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { reply } from '../../../bot/respond.js';
import type { SlashCommand } from '../../../bot/types.js';
import { buildStatsEmbed } from '../../../core/games/statsEmbed.js';
import { UserError } from '../../../lib/errors.js';
import type { AccountType, TimeWindow } from '../api/fortniteApiClient.js';
import type { FortniteStatsService } from '../services/stats.js';

export function buildFortniteCommandData() {
  return new SlashCommandBuilder()
    .setName('fortnite')
    .setDescription('Statistiques Fortnite Battle Royale (API non officielle fortnite-api.com)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('stats')
        .setDescription('Victoires, K/D et matchs d’un joueur (statistiques publiques uniquement)')
        .addStringOption((option) => option.setName('joueur').setDescription('Pseudo du compte').setRequired(true).setMaxLength(50))
        .addStringOption((option) =>
          option
            .setName('plateforme')
            .setDescription('Type de compte (Epic par défaut)')
            .addChoices({ name: 'Epic Games', value: 'epic' }, { name: 'PlayStation', value: 'psn' }, { name: 'Xbox', value: 'xbl' }),
        )
        .addStringOption((option) =>
          option.setName('periode').setDescription('Carrière par défaut').addChoices({ name: 'Carrière', value: 'lifetime' }, { name: 'Saison en cours', value: 'season' }),
        ),
    );
}

export function createFortniteCommand(service: FortniteStatsService): SlashCommand {
  return {
    data: buildFortniteCommandData(),
    defer: () => 'public',
    execute: async (_context, interaction) => {
      const playerName = interaction.options.getString('joueur', true).trim();
      if (!playerName) throw new UserError('Indique le pseudo du joueur.');
      const stats = await service.getPlayerStats({
        name: playerName,
        accountType: (interaction.options.getString('plateforme') ?? 'epic') as AccountType,
        timeWindow: (interaction.options.getString('periode') ?? 'lifetime') as TimeWindow,
      });
      await reply(interaction, { embeds: [buildStatsEmbed(stats)] });
    },
  };
}
