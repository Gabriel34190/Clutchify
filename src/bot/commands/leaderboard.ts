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
  .addStringOption((o) => o.setName('type').setDescription('Classement').setRequired(true).addChoices(...KINDS))
  .addStringOption((o) => o.setName('sort').setDescription('Tri (joueurs, équipes, capitaines)').addChoices({ name: 'Victoires', value: 'wins' }, { name: 'Win rate (5 matchs min.)', value: 'winrate' }))
  .addStringOption((o) => o.setName('game').setDescription('Filtrer par jeu').setAutocomplete(true))
  .addStringOption((o) => o.setName('tournament').setDescription('Filtrer par tournoi').setAutocomplete(true))
  .addStringOption((o) => o.setName('period').setDescription('Période').addChoices(...PERIOD_CHOICES));

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(ctx, i);
  const kind = i.options.getString('type', true) as LeaderboardKind;
  const sort = (i.options.getString('sort') ?? 'wins') as 'wins' | 'winrate';
  const game = i.options.getString('game') ?? undefined;
  const tVal = i.options.getString('tournament');
  const tournament = tVal ? await findTournament(ctx.db, actor.guildId, tVal) : undefined;
  const period = (i.options.getString('period') ?? 'all') as Period;
  const rows = await leaderboard(ctx.db, actor.guildId, kind, { sort, game, tournamentId: tournament?.id, since: periodStart(period), limit: 15 });
  const title = KINDS.find((k) => k.value === kind)!.name;
  const lines = rows.map((r, idx) => {
    const who = r.userId ? `**${r.name}** <@${r.userId}>` : `**${r.name}**`;
    if (kind === 'players' || kind === 'teams' || kind === 'captains') return `${rankLabel(idx)} ${who} — ${r.wins}V / ${r.played} · ${winRate(r.winRate ?? null)}`;
    if (kind === 'mvp') return `${rankLabel(idx)} ${who} — ⭐ ${r.value} MVP`;
    return `${rankLabel(idx)} ${who} — 🏆 ${r.value} titre(s)`;
  });
  const filters = [game && `🎮 ${game}`, tournament && `🏆 ${tournament.name}`, period !== 'all' && `📅 ${PERIOD_CHOICES.find((p) => p.value === period)?.name}`, ['players', 'teams', 'captains'].includes(kind) && (sort === 'winrate' ? 'Tri : win rate' : 'Tri : victoires')].filter(Boolean).join(' · ');
  await reply(i, {
    embeds: [brandEmbed().setTitle(`🏅 ${title}`).setDescription(`${filters ? `${filters}\n\n` : ''}${lines.join('\n') || '_Pas encore de résultats enregistrés pour ce classement._'}`)],
    allowedMentions: { parse: [] },
  });
}

export const leaderboardCommand: SlashCommand = { data, defer: () => 'public', execute };
