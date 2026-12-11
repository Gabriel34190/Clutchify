import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type AttachmentBuilder, type EmbedBuilder } from 'discord.js';
import { and, eq } from 'drizzle-orm';
import { bracketTheme } from '../../cards/bracketThemes.js';
import { EMBED_COLORS } from '../../cards/theme.js';
import { awards, players, type Match, type Team, type Tournament } from '../../db/schema.js';
import { discordTime } from '../../lib/time.js';
import { getMedia } from '../../services/media.js';
import { latestTournamentPoll } from '../../services/mvpVotes.js';
import { FORMAT_LABELS, listEntries, listMatches, teamNames } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { customId } from '../types.js';
import { brandEmbed, field, matchLine, pngAttachment, truncate } from '../ui/embeds.js';
import { buildBracketPreview, buildBracketView, STATUS_LABELS } from './tournamentView.js';

function progressBar(done: number, total: number, width = 16): string {
  if (total === 0) return '░'.repeat(width);
  const full = Math.round((done / total) * width);
  return `${'█'.repeat(full)}${'░'.repeat(width - full)}`;
}

/** Wins/losses of each team within this tournament only. */
function tournamentRecords(tournamentMatches: Match[]): { teamId: string; wins: number; losses: number; forfeits: number }[] {
  const records = new Map<string, { teamId: string; wins: number; losses: number; forfeits: number }>();
  const recordOf = (id: string) => records.get(id) ?? records.set(id, { teamId: id, wins: 0, losses: 0, forfeits: 0 }).get(id)!;
  for (const match of tournamentMatches) {
    if (match.status !== 'completed' || !match.team1Id || !match.team2Id || !match.winnerId) continue;
    const loser = match.winnerId === match.team1Id ? match.team2Id : match.team1Id;
    recordOf(match.winnerId).wins++;
    recordOf(loser).losses++;
    if (match.forfeit) recordOf(loser).forfeits++;
  }
  return [...records.values()].sort((first, second) => second.wins - first.wins || first.losses - second.losses);
}

/**
 * The "big screen" view of a tournament: header with progress, podium and MVP, bracket or
 * standings with the tournament's style, team records, next matches, and quick actions.
 */
export async function buildTournamentDisplay(context: AppContext, tournament: Tournament): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const [tournamentMatches, entries, logo] = await Promise.all([listMatches(context.db, tournament.id), listEntries(context.db, tournament.id, ['approved', 'disqualified', 'pending']), getMedia(context.db, tournament.guildId, tournament.logoMediaId)]);
  const names = await teamNames(context.db, [...tournamentMatches.flatMap((match) => [match.team1Id, match.team2Id]), tournament.winnerTeamId, tournament.runnerUpTeamId]);
  for (const entry of entries) names.set(entry.teamId, entry.team);
  const label = (id: string | null | undefined) => (id ? (names.get(id)?.name ?? '?') : '—');
  const theme = bracketTheme(tournament.bracketTheme);
  const color = tournament.bracketColor ?? parseInt(theme.accent.slice(1), 16);
  const files: AttachmentBuilder[] = [];
  const embeds: EmbedBuilder[] = [];

  // 1. Header.
  const playable = tournamentMatches.filter((match) => match.team1Id && match.team2Id && match.status !== 'cancelled');
  const done = playable.filter((match) => match.status === 'completed').length;
  const hero = brandEmbed(tournament.status === 'completed' ? EMBED_COLORS.gold : color)
    .setTitle(`🏆 ${tournament.name}`)
    .setDescription(truncate(tournament.description ?? `${FORMAT_LABELS[tournament.format]} · ${tournament.game}`, 600))
    .addFields(
      field('Statut', STATUS_LABELS[tournament.status]),
      field('Format', `${FORMAT_LABELS[tournament.format]} · Bo${tournament.bestOf}${tournament.finalBestOf ? ` (finale Bo${tournament.finalBestOf})` : ''}`),
      field('Équipes', `${entries.filter((entry) => entry.status === 'approved').length}/${tournament.maxTeams}`),
      field('Progression', tournamentMatches.length ? `\`${progressBar(done, playable.length)}\` ${done}/${playable.length} matchs` : '_Pas encore lancé_', false),
      field('Début', tournament.startedAt ? discordTime(tournament.startedAt, 'f') : tournament.startsAt ? discordTime(tournament.startsAt, 'f') : 'À annoncer'),
      field('Fin', tournament.completedAt ? discordTime(tournament.completedAt, 'f') : '—'),
      field('ID', `\`${tournament.id.slice(0, 8)}\``),
    );
  if (logo) {
    files.push(pngAttachment(logo.data, 'tlogo'));
    hero.setThumbnail('attachment://tlogo.png');
  }
  embeds.push(hero);

  // 2. Podium + MVP.
  const [mvpAward] = await context.db
    .select({ name: players.competitiveName, userId: players.userId })
    .from(awards)
    .innerJoin(players, eq(players.id, awards.playerId))
    .where(and(eq(awards.tournamentId, tournament.id), eq(awards.code, 'TOURNAMENT_MVP')))
    .limit(1);
  const poll = await latestTournamentPoll(context.db, tournament.id);
  const mvpLine = mvpAward ? `🎖️ **MVP : ${mvpAward.name}** (<@${mvpAward.userId}>)` : poll?.status === 'open' ? `🗳️ Vote MVP en cours — fin ${discordTime(poll.closesAt, 'R')}` : null;
  if (tournament.status === 'completed' && tournament.winnerTeamId) {
    embeds.push(
      brandEmbed(EMBED_COLORS.gold)
        .setTitle('👑 Podium')
        .setDescription([`🥇 **${label(tournament.winnerTeamId)}**`, tournament.runnerUpTeamId ? `🥈 ${label(tournament.runnerUpTeamId)}` : null, mvpLine].filter(Boolean).join('\n')),
    );
  } else if (mvpLine) embeds.push(brandEmbed(color).setDescription(mvpLine));

  // 3. Bracket (image with the tournament's style) or standings.
  const bracket = await buildBracketPreview(context, tournament);
  if (bracket && (tournamentMatches.length > 0 || tournament.status === 'registration')) {
    files.push(bracket);
    embeds.push(brandEmbed(color).setTitle(tournamentMatches.length ? '🌳 Arbre du tournoi' : '🌳 Aperçu de l’arbre').setImage('attachment://bracket.png'));
  }
  if (tournamentMatches.length && !tournamentMatches.some((match) => ['main', 'upper', 'lower', 'grand_final'].includes(match.stage))) {
    const view = await buildBracketView(context, tournament);
    const standings = view.embeds[0];
    if (standings) embeds.push(standings.setColor(color).setImage(null));
  }

  // 4. Team records + next matches.
  const records = tournamentRecords(tournamentMatches);
  if (records.length) {
    const lines = records.slice(0, 16).map((record, index) => `${String(index + 1).padStart(2)}. ${label(record.teamId).slice(0, 20).padEnd(20)} ${String(record.wins).padStart(2)}V ${String(record.losses).padStart(2)}D${record.forfeits ? ` (${record.forfeits} FF)` : ''}`);
    embeds.push(brandEmbed(color).setTitle('📈 Bilan dans le tournoi').setDescription(`\`\`\`\n${lines.join('\n')}\n\`\`\``));
  }
  const next = tournamentMatches.filter((match) => match.status === 'ready' || match.status === 'reported');
  if (next.length) embeds.push(brandEmbed(color).setTitle('🎮 Matchs à jouer').setDescription(truncate(next.slice(0, 12).map((match) => matchLine(match, names as Map<string, Team>)).join('\n'), 4000)));

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('tn', 'teams', tournament.id)).setLabel('Équipes').setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(customId('tn', 'export', tournament.id)).setLabel('Exporter CSV / JSON').setEmoji('📥').setStyle(ButtonStyle.Secondary),
  );
  if (tournament.status === 'ongoing' || tournament.status === 'completed') row.addComponents(new ButtonBuilder().setCustomId(customId('tn', 'mvp', tournament.id)).setLabel('Vote MVP').setEmoji('🗳️').setStyle(ButtonStyle.Primary));
  return { embeds: embeds.slice(0, 10), files, components: [row] };
}
