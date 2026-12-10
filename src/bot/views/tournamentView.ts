import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type AttachmentBuilder, type EmbedBuilder } from 'discord.js';
import { renderBracketImage } from '../../cards/bracketImage.js';
import { EMBED_COLORS } from '../../cards/theme.js';
import { eq } from 'drizzle-orm';
import { tournaments, type Guild, type Match, type Team, type Tournament } from '../../db/schema.js';
import { discordTime } from '../../lib/time.js';
import { getMedia } from '../../services/media.js';
import { getRoster } from '../../services/teams.js';
import {
  computeTournamentStandings,
  infoMessageOf,
  setInfoMessage,
  FORMAT_LABELS,
  listEntries,
  listMatches,
  teamNames,
  type ProgressReport,
} from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { announce } from '../discord.js';
import { cid } from '../types.js';
import { brandEmbed, field, groupName, matchLine, pngAttachment, truncate } from '../ui/embeds.js';

export const STATUS_LABELS: Record<Tournament['status'], string> = {
  registration: '📝 Inscriptions ouvertes',
  ongoing: '🔥 En cours',
  completed: '🏁 Terminé',
  cancelled: '🚫 Annulé',
};

export function tournamentButtons(t: Tournament) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (t.status === 'registration') {
    row.addComponents(new ButtonBuilder().setCustomId(cid('tn', 'reg', t.id)).setLabel('Inscrire mon équipe').setEmoji('✍️').setStyle(ButtonStyle.Success));
  }
  row.addComponents(
    new ButtonBuilder().setCustomId(cid('tn', 'teams', t.id)).setLabel('Équipes').setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(cid('tn', 'bracket', t.id)).setLabel(t.format.includes('elimination') ? 'Bracket' : 'Classement').setEmoji('📊').setStyle(ButtonStyle.Primary).setDisabled(t.status === 'registration'),
  );
  return row;
}

export async function buildTournamentInfo(ctx: AppContext, t: Tournament): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const entries = await listEntries(ctx.db, t.id, ['approved', 'pending']);
  const approved = entries.filter((e) => e.status === 'approved');
  const winner = t.winnerTeamId ? (await teamNames(ctx.db, [t.winnerTeamId])).get(t.winnerTeamId) : undefined;
  const e = brandEmbed(t.status === 'completed' ? EMBED_COLORS.gold : undefined)
    .setTitle(`🏆 ${t.name}`)
    .setDescription(truncate(t.description ?? '_Pas de description._', 1000))
    .addFields(
      field('Statut', STATUS_LABELS[t.status]),
      field('Jeu', t.game),
      field('Format', `${FORMAT_LABELS[t.format]}${t.format === 'swiss' && t.swissRounds ? ` · ${t.swissRounds} rondes` : ''}${t.groupCount && (t.format === 'group_stage' || t.format === 'groups_playoffs') ? ` · ${t.groupCount} groupes${t.advancePerGroup ? `, ${t.advancePerGroup} qualifiés/groupe` : ''}` : ''}`),
      field('Matchs', `Bo${t.bestOf}${t.finalBestOf ? ` · finale Bo${t.finalBestOf}` : ''}`),
      field('Équipes', `${approved.length}/${t.maxTeams}${entries.length > approved.length ? ` (+${entries.length - approved.length} en attente)` : ''}`),
      field('Début', t.startsAt ? `${discordTime(t.startsAt, 'F')} (${discordTime(t.startsAt, 'R')})` : 'À annoncer'),
    );
  if (t.requirements || t.minRosterSize > 1) {
    e.addFields(field('Conditions', [t.minRosterSize > 1 ? `Effectif minimum : ${t.minRosterSize} joueurs` : '', t.requirements ?? ''].filter(Boolean).join('\n'), false));
  }
  if (winner) e.addFields(field('🥇 Champion', `**${winner.name}**`, false));
  const files: AttachmentBuilder[] = [];
  const logo = await getMedia(ctx.db, t.guildId, t.logoMediaId);
  const banner = await getMedia(ctx.db, t.guildId, t.bannerMediaId);
  if (logo) {
    files.push(pngAttachment(logo.data, 'tlogo'));
    e.setThumbnail('attachment://tlogo.png');
  }
  if (banner) {
    files.push(pngAttachment(banner.data, 'tbanner'));
    e.setImage('attachment://tbanner.png');
  }
  return { embeds: [e], files };
}

function standingsTable(rows: { teamId: string; played: number; wins: number; losses: number; diff: number; buchholz: number }[], names: Map<string, Team>, swiss: boolean): string {
  const header = `#  ${'Équipe'.padEnd(18)} J  V  D  ${swiss ? 'Bh ' : ''}Diff`;
  const lines = rows.map((r, i) => {
    const n = (names.get(r.teamId)?.name ?? '?').slice(0, 18).padEnd(18);
    return `${String(i + 1).padEnd(2)} ${n} ${String(r.played).padEnd(2)} ${String(r.wins).padEnd(2)} ${String(r.losses).padEnd(2)} ${swiss ? String(r.buchholz).padEnd(3) : ''}${r.diff > 0 ? '+' : ''}${r.diff}`;
  });
  return `\`\`\`\n${header}\n${lines.join('\n')}\n\`\`\``;
}

/** Bracket (image) for elimination formats, standings (table) for league formats, plus open matches. */
export async function buildBracketView(ctx: AppContext, t: Tournament): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const ms = await listMatches(ctx.db, t.id);
  const names = await teamNames(ctx.db, ms.flatMap((m) => [m.team1Id, m.team2Id]).concat((await listEntries(ctx.db, t.id, ['approved', 'disqualified'])).map((e) => e.teamId)));
  const embeds: EmbedBuilder[] = [];
  const files: AttachmentBuilder[] = [];
  const e = brandEmbed().setTitle(`📊 ${t.name} — ${FORMAT_LABELS[t.format]}`).setDescription(STATUS_LABELS[t.status]);
  if (ms.length === 0) {
    e.setDescription('Le bracket sera généré au lancement du tournoi (`/tournament start`).');
    return { embeds: [e], files };
  }
  const hasElim = ms.some((m) => ['main', 'upper', 'lower', 'playoff', 'grand_final'].includes(m.stage));
  if (t.format === 'round_robin' || t.format === 'swiss' || t.format === 'group_stage' || t.format === 'groups_playoffs') {
    const tables = await computeTournamentStandings(ctx.db, t, t.format === 'swiss' ? 'swiss' : t.format === 'round_robin' ? undefined : 'group');
    for (const tb of tables) {
      e.addFields(field(tb.groupIndex !== null && tables.length > 1 ? groupName(tb.groupIndex) : t.format === 'swiss' ? `Classement suisse (ronde ${String(t.state.currentRound ?? 1)}/${String(t.state.swissRounds ?? '?')})` : 'Classement', standingsTable(tb.standings, names, t.format === 'swiss'), false));
    }
  }
  if (hasElim) {
    const nameMap = new Map([...names.entries()].map(([id, team]) => [id, team.name]));
    files.push(pngAttachment(renderBracketImage(t.name, ms, nameMap), 'bracket'));
    e.setImage('attachment://bracket.png');
  }
  embeds.push(e);
  const open = ms.filter((m) => m.status === 'ready' || m.status === 'reported');
  if (open.length) {
    embeds.push(brandEmbed().setTitle('🎮 Matchs à jouer').setDescription(truncate(open.map((m) => matchLine(m, names)).join('\n'), 4000)));
  }
  return { embeds, files };
}

async function captainsMention(ctx: AppContext, teamIds: (string | null)[]): Promise<string[]> {
  const ids: string[] = [];
  for (const id of teamIds) {
    if (!id) continue;
    const roster = await getRoster(ctx.db, id);
    for (const r of roster) if (r.role === 'captain' || r.role === 'manager') ids.push(r.player.userId);
  }
  return [...new Set(ids)];
}

/** Public announcements after a validated result (best effort, never throws). */
export async function announceProgress(ctx: AppContext, g: Guild, t: Tournament | null, report: ProgressReport): Promise<void> {
  try {
    const names = await teamNames(ctx.db, [report.match.team1Id, report.match.team2Id, ...report.readyMatches.flatMap((m) => [m.team1Id, m.team2Id]), ...(report.newRound?.matches ?? []).flatMap((m) => [m.team1Id, m.team2Id]), report.completed?.winnerId, report.completed?.runnerUpId]);
    const title = t ? `🏆 ${t.name}` : '⚔️ Résultat';
    const lines = [`✅ ${matchLine(report.match, names).replace(/^✅ /, '')}`];
    const toPlay: Match[] = [...report.readyMatches, ...(report.newRound?.matches ?? [])].filter((m, i, a) => a.findIndex((x) => x.id === m.id) === i && m.status === 'ready');
    const mentions = await captainsMention(ctx, toPlay.flatMap((m) => [m.team1Id, m.team2Id]));
    if (report.newRound) lines.push('', report.newRound.stage === 'swiss' ? `🔀 **Ronde ${report.newRound.round} générée !**` : '🏟️ **Les playoffs commencent !**');
    if (toPlay.length) lines.push('', '**Matchs prêts :**', ...toPlay.map((m) => matchLine(m, names)), '', 'Capitaines : déclarez le score avec `/tournament result`.');
    const embeds = [brandEmbed().setTitle(title).setDescription(truncate(lines.join('\n'), 4000))];
    if (report.completed) {
      const w = names.get(report.completed.winnerId);
      const r = report.completed.runnerUpId ? names.get(report.completed.runnerUpId) : undefined;
      embeds.push(
        brandEmbed(EMBED_COLORS.gold)
          .setTitle(`👑 ${w?.name ?? 'Champion'} remporte ${t?.name ?? 'le tournoi'} !`)
          .setDescription(`🥇 **${w?.name ?? '?'}**${r ? `\n🥈 ${r.name}` : ''}\n\nFélicitations ! Les badges ont été attribués automatiquement.`),
      );
    }
    await announce(ctx, g, { content: mentions.length ? mentions.map((id) => `<@${id}>`).join(' ') : undefined, embeds, allowedMentions: { users: mentions } });
    if (report.completed && t) await refreshTournamentInfo(ctx, t.id);
  } catch (e) {
    ctx.logger.warn({ err: e }, 'progress announcement failed');
  }
}

/** Remembers `message` as the tournament's public card (the one kept up to date). */
export async function trackInfoMessage(ctx: AppContext, t: Tournament, message: { channelId: string; id: string }): Promise<void> {
  await setInfoMessage(ctx.db, t.id, { channelId: message.channelId, messageId: message.id }).catch((e: unknown) => ctx.logger.warn({ err: e }, 'could not track info message'));
}

/**
 * Re-renders the tournament's public card (team count, status, buttons) after a change.
 * Best effort: a deleted message or a missing permission is ignored.
 */
export async function refreshTournamentInfo(ctx: AppContext, tournamentId: string): Promise<void> {
  try {
    const [t] = await ctx.db.select().from(tournaments).where(eq(tournaments.id, tournamentId));
    const ref = t ? infoMessageOf(t) : null;
    if (!t || !ref) return;
    const channel = await ctx.client.channels.fetch(ref.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;
    const info = await buildTournamentInfo(ctx, t);
    await channel.messages.edit(ref.messageId, { ...info, components: [tournamentButtons(t)], attachments: [] });
  } catch (e) {
    ctx.logger.debug({ err: e, tournamentId }, 'tournament card refresh skipped');
  }
}
