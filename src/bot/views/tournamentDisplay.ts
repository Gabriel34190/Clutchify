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
import { cid } from '../types.js';
import { brandEmbed, field, matchLine, pngAttachment, truncate } from '../ui/embeds.js';
import { buildBracketPreview, buildBracketView, STATUS_LABELS } from './tournamentView.js';

function progressBar(done: number, total: number, width = 16): string {
  if (total === 0) return '░'.repeat(width);
  const full = Math.round((done / total) * width);
  return `${'█'.repeat(full)}${'░'.repeat(width - full)}`;
}

/** Wins/losses of each team within this tournament only. */
function tournamentRecords(ms: Match[]): { teamId: string; w: number; l: number; ff: number }[] {
  const rec = new Map<string, { teamId: string; w: number; l: number; ff: number }>();
  const get = (id: string) => rec.get(id) ?? rec.set(id, { teamId: id, w: 0, l: 0, ff: 0 }).get(id)!;
  for (const m of ms) {
    if (m.status !== 'completed' || !m.team1Id || !m.team2Id || !m.winnerId) continue;
    const loser = m.winnerId === m.team1Id ? m.team2Id : m.team1Id;
    get(m.winnerId).w++;
    get(loser).l++;
    if (m.forfeit) get(loser).ff++;
  }
  return [...rec.values()].sort((a, b) => b.w - a.w || a.l - b.l);
}

/**
 * The "big screen" view of a tournament: header with progress, podium and MVP, bracket or
 * standings with the tournament's style, team records, next matches, and quick actions.
 */
export async function buildTournamentDisplay(ctx: AppContext, t: Tournament): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const [ms, entries, logo] = await Promise.all([listMatches(ctx.db, t.id), listEntries(ctx.db, t.id, ['approved', 'disqualified', 'pending']), getMedia(ctx.db, t.guildId, t.logoMediaId)]);
  const names = await teamNames(ctx.db, [...ms.flatMap((m) => [m.team1Id, m.team2Id]), t.winnerTeamId, t.runnerUpTeamId]);
  for (const e of entries) names.set(e.teamId, e.team);
  const label = (id: string | null | undefined) => (id ? (names.get(id)?.name ?? '?') : '—');
  const theme = bracketTheme(t.bracketTheme);
  const color = t.bracketColor ?? parseInt(theme.accent.slice(1), 16);
  const files: AttachmentBuilder[] = [];
  const embeds: EmbedBuilder[] = [];

  // 1. Header.
  const playable = ms.filter((m) => m.team1Id && m.team2Id && m.status !== 'cancelled');
  const done = playable.filter((m) => m.status === 'completed').length;
  const hero = brandEmbed(t.status === 'completed' ? EMBED_COLORS.gold : color)
    .setTitle(`🏆 ${t.name}`)
    .setDescription(truncate(t.description ?? `${FORMAT_LABELS[t.format]} · ${t.game}`, 600))
    .addFields(
      field('Statut', STATUS_LABELS[t.status]),
      field('Format', `${FORMAT_LABELS[t.format]} · Bo${t.bestOf}${t.finalBestOf ? ` (finale Bo${t.finalBestOf})` : ''}`),
      field('Équipes', `${entries.filter((e) => e.status === 'approved').length}/${t.maxTeams}`),
      field('Progression', ms.length ? `\`${progressBar(done, playable.length)}\` ${done}/${playable.length} matchs` : '_Pas encore lancé_', false),
      field('Début', t.startedAt ? discordTime(t.startedAt, 'f') : t.startsAt ? discordTime(t.startsAt, 'f') : 'À annoncer'),
      field('Fin', t.completedAt ? discordTime(t.completedAt, 'f') : '—'),
      field('ID', `\`${t.id.slice(0, 8)}\``),
    );
  if (logo) {
    files.push(pngAttachment(logo.data, 'tlogo'));
    hero.setThumbnail('attachment://tlogo.png');
  }
  embeds.push(hero);

  // 2. Podium + MVP.
  const [mvpAward] = await ctx.db
    .select({ name: players.competitiveName, userId: players.userId })
    .from(awards)
    .innerJoin(players, eq(players.id, awards.playerId))
    .where(and(eq(awards.tournamentId, t.id), eq(awards.code, 'TOURNAMENT_MVP')))
    .limit(1);
  const poll = await latestTournamentPoll(ctx.db, t.id);
  const mvpLine = mvpAward ? `🎖️ **MVP : ${mvpAward.name}** (<@${mvpAward.userId}>)` : poll?.status === 'open' ? `🗳️ Vote MVP en cours — fin ${discordTime(poll.closesAt, 'R')}` : null;
  if (t.status === 'completed' && t.winnerTeamId) {
    embeds.push(
      brandEmbed(EMBED_COLORS.gold)
        .setTitle('👑 Podium')
        .setDescription([`🥇 **${label(t.winnerTeamId)}**`, t.runnerUpTeamId ? `🥈 ${label(t.runnerUpTeamId)}` : null, mvpLine].filter(Boolean).join('\n')),
    );
  } else if (mvpLine) embeds.push(brandEmbed(color).setDescription(mvpLine));

  // 3. Bracket (image with the tournament's style) or standings.
  const bracket = await buildBracketPreview(ctx, t);
  if (bracket && (ms.length > 0 || t.status === 'registration')) {
    files.push(bracket);
    embeds.push(brandEmbed(color).setTitle(ms.length ? '🌳 Arbre du tournoi' : '🌳 Aperçu de l’arbre').setImage('attachment://bracket.png'));
  }
  if (ms.length && !ms.some((m) => ['main', 'upper', 'lower', 'grand_final'].includes(m.stage))) {
    const view = await buildBracketView(ctx, t);
    const standings = view.embeds[0];
    if (standings) embeds.push(standings.setColor(color).setImage(null));
  }

  // 4. Team records + next matches.
  const records = tournamentRecords(ms);
  if (records.length) {
    const lines = records.slice(0, 16).map((r, i) => `${String(i + 1).padStart(2)}. ${label(r.teamId).slice(0, 20).padEnd(20)} ${String(r.w).padStart(2)}V ${String(r.l).padStart(2)}D${r.ff ? ` (${r.ff} FF)` : ''}`);
    embeds.push(brandEmbed(color).setTitle('📈 Bilan dans le tournoi').setDescription(`\`\`\`\n${lines.join('\n')}\n\`\`\``));
  }
  const next = ms.filter((m) => m.status === 'ready' || m.status === 'reported');
  if (next.length) embeds.push(brandEmbed(color).setTitle('🎮 Matchs à jouer').setDescription(truncate(next.slice(0, 12).map((m) => matchLine(m, names as Map<string, Team>)).join('\n'), 4000)));

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('tn', 'teams', t.id)).setLabel('Équipes').setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(cid('tn', 'export', t.id)).setLabel('Exporter CSV / JSON').setEmoji('📥').setStyle(ButtonStyle.Secondary),
  );
  if (t.status === 'ongoing' || t.status === 'completed') row.addComponents(new ButtonBuilder().setCustomId(cid('tn', 'mvp', t.id)).setLabel('Vote MVP').setEmoji('🗳️').setStyle(ButtonStyle.Primary));
  return { embeds: embeds.slice(0, 10), files, components: [row] };
}
