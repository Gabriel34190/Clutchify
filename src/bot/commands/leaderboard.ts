import { SlashCommandBuilder, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { periodStart, type Period } from '../../lib/time.js';
import { leaderboard, type LeaderboardKind } from '../../services/stats.js';
import { findTournament } from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import type { SlashCommand } from '../types.js';
import { brandEmbed, rankLabel, winRate } from '../ui/embeds.js';
import { PERIOD_CHOICES } from './player.js';

const KINDS: { name: string; value: LeaderboardKind }[] = [
  { name: 'Meilleurs joueurs', value: 'players' },
  { name: 'Meilleures équipes', value: 'teams' },
  { name: 'Meilleurs capitaines', value: 'captains' },
  { name: 'Plus grands palmarès (joueurs)', value: 'titles' },
  { name: 'Plus grands palmarès (équipes)', value: 'team_titles' },
  { name: 'Meilleures performances (MVP)', value: 'mvp' },
];

const data = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('Classements du serveur (calculés à partir des résultats validés)')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((option) => option.setName('type').setDescription('Classement').setRequired(true).addChoices(...KINDS))
  .addStringOption((option) => option.setName('sort').setDescription('Tri (joueurs, équipes, capitaines)').addChoices({ name: 'Victoires', value: 'wins' }, { name: 'Win rate (5 matchs min.)', value: 'winrate' }))
  .addStringOption((option) => option.setName('game').setDescription('Filtrer par jeu').setAutocomplete(true))
  .addStringOption((option) => option.setName('tournament').setDescription('Filtrer par tournoi').setAutocomplete(true))
  .addStringOption((option) => option.setName('period').setDescription('Période').addChoices(...PERIOD_CHOICES));

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(context, interaction);
  const kind = interaction.options.getString('type', true) as LeaderboardKind;
  const sort = (interaction.options.getString('sort') ?? 'wins') as 'wins' | 'winrate';
  const game = interaction.options.getString('game') ?? undefined;
  const tournamentInput = interaction.options.getString('tournament');
  const tournament = tournamentInput ? await findTournament(context.db, actor.guildId, tournamentInput) : undefined;
  const period = (interaction.options.getString('period') ?? 'all') as Period;
  const rows = await leaderboard(context.db, actor.guildId, kind, { sort, game, tournamentId: tournament?.id, since: periodStart(period), limit: 15 });
  const title = KINDS.find((choice) => choice.value === kind)!.name;
  const lines = rows.map((row, index) => {
    const who = row.userId ? `**${row.name}** <@${row.userId}>` : `**${row.name}**`;
    if (kind === 'players' || kind === 'teams' || kind === 'captains') return `${rankLabel(index)} ${who} — ${row.wins}V / ${row.played} · ${winRate(row.winRate ?? null)}`;
    if (kind === 'mvp') return `${rankLabel(index)} ${who} — ⭐ ${row.value} MVP`;
    return `${rankLabel(index)} ${who} — 🏆 ${row.value} titre(s)`;
  });
  const filters = [game && `🎮 ${game}`, tournament && `🏆 ${tournament.name}`, period !== 'all' && `📅 ${PERIOD_CHOICES.find((choice) => choice.value === period)?.name}`, ['players', 'teams', 'captains'].includes(kind) && (sort === 'winrate' ? 'Tri : win rate' : 'Tri : victoires')].filter(Boolean).join(' · ');
  await reply(interaction, {
    embeds: [brandEmbed().setTitle(`🏅 ${title}`).setDescription(`${filters ? `${filters}\n\n` : ''}${lines.join('\n') || '_Pas encore de résultats enregistrés pour ce classement._'}`)],
    allowedMentions: { parse: [] },
  });
}

export const leaderboardCommand: SlashCommand = { data, defer: () => 'public', execute };
