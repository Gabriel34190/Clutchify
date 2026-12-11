import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type AttachmentBuilder, type EmbedBuilder } from 'discord.js';
import { renderBracketImage, type BracketStyle } from '../../cards/bracketImage.js';
import { bracketTheme } from '../../cards/bracketThemes.js';
import { tryLoadImage } from '../../cards/draw.js';
import { colorToHex } from '../../lib/validation.js';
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
import { planSingleElimination, sortPlanned } from '../../services/bracket.js';
import type { AppContext } from '../context.js';
import { announce } from '../discord.js';
import { customId } from '../types.js';
import { brandEmbed, field, groupName, matchLine, pngAttachment, truncate } from '../ui/embeds.js';

export const STATUS_LABELS: Record<Tournament['status'], string> = {
  registration: '📝 Inscriptions ouvertes',
  ongoing: '🔥 En cours',
  completed: '🏁 Terminé',
  cancelled: '🚫 Annulé',
};

/** Opens the round-by-round score picker (roundScorePanel.ts) for the matches the clicker may report. */
export function reportScoreButton(tournamentId: string): ButtonBuilder {
  return new ButtonBuilder().setCustomId(customId('rs', 'list', tournamentId)).setLabel('Déclarer un score').setEmoji('📝').setStyle(ButtonStyle.Success);
}

export function tournamentButtons(tournament: Tournament) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (tournament.status === 'registration') {
    row.addComponents(new ButtonBuilder().setCustomId(customId('tn', 'reg', tournament.id)).setLabel('Inscrire mon équipe').setEmoji('✍️').setStyle(ButtonStyle.Success));
  }
  row.addComponents(
    new ButtonBuilder().setCustomId(customId('tn', 'teams', tournament.id)).setLabel('Équipes').setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(customId('tn', 'bracket', tournament.id)).setLabel(tournament.format.includes('elimination') ? 'Bracket' : 'Classement').setEmoji('📊').setStyle(ButtonStyle.Primary).setDisabled(tournament.status === 'registration'),
  );
  if (tournament.status === 'registration') {
    // Organizers only (checked on click): start before the tournament is full.
    row.addComponents(new ButtonBuilder().setCustomId(customId('tn', 'launch', tournament.id)).setLabel('Lancer').setEmoji('🚀').setStyle(ButtonStyle.Secondary));
  }
  if (tournament.status === 'ongoing') row.addComponents(reportScoreButton(tournament.id));
  if (tournament.status === 'ongoing' || tournament.status === 'completed') {
    row.addComponents(new ButtonBuilder().setCustomId(customId('tn', 'mvp', tournament.id)).setLabel('Vote MVP').setEmoji('🗳️').setStyle(ButtonStyle.Secondary));
  }
  return row;
}

/** Bracket image style of a tournament: theme, custom colour, neon, background, team logos, champion. */
export async function bracketStyleFor(context: AppContext, tournament: Tournament, teamList: Team[]): Promise<Partial<BracketStyle>> {
  const theme = bracketTheme(tournament.bracketTheme);
  const [background, tournamentLogo, ...logoImages] = await Promise.all([
    getMedia(context.db, tournament.guildId, tournament.bracketBgMediaId).then((match) => tryLoadImage(match?.data)),
    getMedia(context.db, tournament.guildId, tournament.logoMediaId).then((match) => tryLoadImage(match?.data)),
    ...teamList.map((team) => getMedia(context.db, tournament.guildId, team.logoMediaId).then((match) => tryLoadImage(match?.data))),
  ]);
  const logos = new Map<string, NonNullable<typeof background>>();
  teamList.forEach((team, index) => {
    const logo = logoImages[index];
    if (logo) logos.set(team.id, logo);
  });
  return {
    accent: tournament.bracketColor !== null ? colorToHex(tournament.bracketColor) : theme.accent,
    backdropGradient: theme.backdropGradient,
    neon: tournament.bracketNeon,
    background,
    tournamentLogo,
    logos,
    championId: tournament.status === 'completed' ? tournament.winnerTeamId : null,
  };
}

export async function buildTournamentInfo(context: AppContext, tournament: Tournament): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const entries = await listEntries(context.db, tournament.id, ['approved', 'pending']);
  const approved = entries.filter((entry) => entry.status === 'approved');
  const winner = tournament.winnerTeamId ? (await teamNames(context.db, [tournament.winnerTeamId])).get(tournament.winnerTeamId) : undefined;
  const embed = brandEmbed(tournament.status === 'completed' ? EMBED_COLORS.gold : undefined)
    .setTitle(`🏆 ${tournament.name}`)
    .setDescription(truncate(tournament.description ?? '_Pas de description._', 1000))
    .addFields(
      field('Statut', STATUS_LABELS[tournament.status]),
      field('Jeu', tournament.game),
      field('Format', `${FORMAT_LABELS[tournament.format]}${tournament.format === 'swiss' && tournament.swissRounds ? ` · ${tournament.swissRounds} rondes` : ''}${tournament.groupCount && (tournament.format === 'group_stage' || tournament.format === 'groups_playoffs') ? ` · ${tournament.groupCount} groupes${tournament.advancePerGroup ? `, ${tournament.advancePerGroup} qualifiés/groupe` : ''}` : ''}`),
      field('Matchs', `Bo${tournament.bestOf}${tournament.finalBestOf ? ` · finale Bo${tournament.finalBestOf}` : ''}${tournament.roundPoints ? ` · manches en ${tournament.roundPoints} pts` : ''}`),
      field('Équipes', `${approved.length}/${tournament.maxTeams}${entries.length > approved.length ? ` (+${entries.length - approved.length} en attente)` : ''}`),
      field('Début', tournament.startsAt ? `${discordTime(tournament.startsAt, 'F')} (${discordTime(tournament.startsAt, 'R')})` : 'À annoncer'),
      field('ID', `\`${tournament.id.slice(0, 8)}\``),
    );
  if (tournament.requirements || tournament.minRosterSize > 1) {
    embed.addFields(field('Conditions', [tournament.minRosterSize > 1 ? `Effectif minimum : ${tournament.minRosterSize} joueurs` : '', tournament.requirements ?? ''].filter(Boolean).join('\n'), false));
  }
  if (winner) embed.addFields(field('🥇 Champion', `**${winner.name}**`, false));
  const files: AttachmentBuilder[] = [];
  const logo = await getMedia(context.db, tournament.guildId, tournament.logoMediaId);
  const banner = await getMedia(context.db, tournament.guildId, tournament.bannerMediaId);
  if (logo) {
    files.push(pngAttachment(logo.data, 'tlogo'));
    embed.setThumbnail('attachment://tlogo.png');
  }
  if (banner) {
    files.push(pngAttachment(banner.data, 'tbanner'));
    embed.setImage('attachment://tbanner.png');
  }
  return { embeds: [embed], files };
}

function standingsTable(rows: { teamId: string; played: number; wins: number; losses: number; diff: number; buchholz: number }[], names: Map<string, Team>, swiss: boolean): string {
  const header = `#  ${'Équipe'.padEnd(18)} J  V  D  ${swiss ? 'Bh ' : ''}Diff`;
  const lines = rows.map((row, index) => {
    const paddedName = (names.get(row.teamId)?.name ?? '?').slice(0, 18).padEnd(18);
    return `${String(index + 1).padEnd(2)} ${paddedName} ${String(row.played).padEnd(2)} ${String(row.wins).padEnd(2)} ${String(row.losses).padEnd(2)} ${swiss ? String(row.buchholz).padEnd(3) : ''}${row.diff > 0 ? '+' : ''}${row.diff}`;
  });
  return `\`\`\`\n${header}\n${lines.join('\n')}\n\`\`\``;
}

/** Bracket (image) for elimination formats, standings (table) for league formats, plus open matches. */
export async function buildBracketView(context: AppContext, tournament: Tournament): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const tournamentMatches = await listMatches(context.db, tournament.id);
  const names = await teamNames(context.db, tournamentMatches.flatMap((match) => [match.team1Id, match.team2Id]).concat((await listEntries(context.db, tournament.id, ['approved', 'disqualified'])).map((entry) => entry.teamId)));
  const embeds: EmbedBuilder[] = [];
  const files: AttachmentBuilder[] = [];
  const embed = brandEmbed().setTitle(`📊 ${tournament.name} — ${FORMAT_LABELS[tournament.format]}`).setDescription(STATUS_LABELS[tournament.status]);
  if (tournamentMatches.length === 0) {
    embed.setDescription('Le bracket sera généré au lancement : automatiquement quand le tournoi est complet, ou avec le bouton 🚀 Lancer.');
    return { embeds: [embed], files };
  }
  const hasElimination = tournamentMatches.some((match) => ['main', 'upper', 'lower', 'playoff', 'grand_final'].includes(match.stage));
  if (tournament.format === 'round_robin' || tournament.format === 'swiss' || tournament.format === 'group_stage' || tournament.format === 'groups_playoffs') {
    const tables = await computeTournamentStandings(context.db, tournament, tournament.format === 'swiss' ? 'swiss' : tournament.format === 'round_robin' ? undefined : 'group');
    for (const table of tables) {
      embed.addFields(field(table.groupIndex !== null && tables.length > 1 ? groupName(table.groupIndex) : tournament.format === 'swiss' ? `Classement suisse (ronde ${String(tournament.state.currentRound ?? 1)}/${String(tournament.state.swissRounds ?? '?')})` : 'Classement', standingsTable(table.standings, names, tournament.format === 'swiss'), false));
    }
  }
  if (hasElimination) {
    const nameMap = new Map([...names.entries()].map(([id, team]) => [id, team.name]));
    files.push(pngAttachment(renderBracketImage(tournament.name, tournamentMatches, nameMap, await bracketStyleFor(context, tournament, [...names.values()])), 'bracket'));
    embed.setImage('attachment://bracket.png');
  }
  embeds.push(embed);
  const open = tournamentMatches.filter((match) => match.status === 'ready' || match.status === 'reported');
  if (open.length) {
    embeds.push(brandEmbed().setTitle('🎮 Matchs à jouer').setDescription(truncate(open.map((match) => matchLine(match, names)).join('\n'), 4000)));
  }
  return { embeds, files };
}

async function captainsMention(context: AppContext, teamIds: (string | null)[]): Promise<string[]> {
  const ids: string[] = [];
  for (const id of teamIds) {
    if (!id) continue;
    const roster = await getRoster(context.db, id);
    for (const row of roster) if (row.role === 'captain' || row.role === 'manager') ids.push(row.player.userId);
  }
  return [...new Set(ids)];
}

/** Public announcements after a validated result (best effort, never throws). */
export async function announceProgress(context: AppContext, guildSettings: Guild, tournament: Tournament | null, report: ProgressReport): Promise<void> {
  try {
    const names = await teamNames(context.db, [report.match.team1Id, report.match.team2Id, ...report.readyMatches.flatMap((match) => [match.team1Id, match.team2Id]), ...(report.newRound?.matches ?? []).flatMap((match) => [match.team1Id, match.team2Id]), report.completed?.winnerId, report.completed?.runnerUpId]);
    const title = tournament ? `🏆 ${tournament.name}` : '⚔️ Résultat';
    const lines = [`✅ ${matchLine(report.match, names).replace(/^✅ /, '')}`];
    const toPlay: Match[] = [...report.readyMatches, ...(report.newRound?.matches ?? [])].filter((match, index, all) => all.findIndex((other) => other.id === match.id) === index && match.status === 'ready');
    const mentions = await captainsMention(context, toPlay.flatMap((match) => [match.team1Id, match.team2Id]));
    if (report.newRound) lines.push('', report.newRound.stage === 'swiss' ? `🔀 **Ronde ${report.newRound.round} générée !**` : '🏟️ **Les playoffs commencent !**');
    if (toPlay.length) lines.push('', '**Matchs prêts :**', ...toPlay.map((match) => matchLine(match, names)), '', 'Capitaines : cliquez sur **📝 Déclarer un score** ci-dessous.');
    const embeds = [brandEmbed().setTitle(title).setDescription(truncate(lines.join('\n'), 4000))];
    if (report.completed) {
      const champion = names.get(report.completed.winnerId);
      const runnerUp = report.completed.runnerUpId ? names.get(report.completed.runnerUpId) : undefined;
      embeds.push(
        brandEmbed(EMBED_COLORS.gold)
          .setTitle(`👑 ${champion?.name ?? 'Champion'} remporte ${tournament?.name ?? 'le tournoi'} !`)
          .setDescription(
            `🥇 **${champion?.name ?? '?'}**${runnerUp ? `\n🥈 ${runnerUp.name}` : ''}\n\n🏆 **${tournament?.name ?? 'Ce tournoi'}** rejoint le palmarès de **${champion?.name ?? 'l’équipe'}**. Les badges ont été attribués automatiquement.`,
          ),
      );
    }
    const files: AttachmentBuilder[] = [];
    if (report.completed) {
      // Final bracket with the champion's crown.
      const finalImage = await buildBracketPreview(context, report.completed.tournament).catch(() => null);
      if (finalImage) {
        files.push(finalImage);
        embeds[embeds.length - 1]!.setImage('attachment://bracket.png');
      }
    }
    // Matches to play: the score is reported with a click, right from the announcement.
    const components = tournament && toPlay.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(reportScoreButton(tournament.id))] : [];
    await announce(context, guildSettings, { content: mentions.length ? mentions.map((id) => `<@${id}>`).join(' ') : undefined, embeds, files, components, allowedMentions: { users: mentions } });
    // Every validated result: refresh the public card and the tournament's CSV/JSON files.
    if (tournament) await (await import('../tournamentSync.js')).tournamentChanged(context, guildSettings.id, tournament.id);
  } catch (error) {
    context.logger.warn({ err: error }, 'progress announcement failed');
  }
}

/** Remembers `message` as the tournament's public card (the one kept up to date). */
export async function trackInfoMessage(context: AppContext, tournament: Tournament, message: { channelId: string; id: string }): Promise<void> {
  await setInfoMessage(context.db, tournament.id, { channelId: message.channelId, messageId: message.id }).catch((error: unknown) => context.logger.warn({ err: error }, 'could not track info message'));
}

/**
 * Re-renders the tournament's public card (team count, status, buttons) after a change.
 * Best effort: a deleted message or a missing permission is ignored.
 */
export async function refreshTournamentInfo(context: AppContext, tournamentId: string): Promise<void> {
  try {
    const [tournament] = await context.db.select().from(tournaments).where(eq(tournaments.id, tournamentId));
    const infoMessage = tournament ? infoMessageOf(tournament) : null;
    if (!tournament || !infoMessage) return;
    const channel = await context.client.channels.fetch(infoMessage.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;
    const info = await buildTournamentInfo(context, tournament);
    await channel.messages.edit(infoMessage.messageId, { ...info, components: [tournamentButtons(tournament)], attachments: [] });
  } catch (error) {
    context.logger.debug({ err: error, tournamentId }, 'tournament card refresh skipped');
  }
}

/**
 * Bracket image with the tournament's style. Before the start, a preview is drawn from the
 * registered teams (or placeholders) laid out as a single-elimination bracket.
 */
export async function buildBracketPreview(context: AppContext, tournament: Tournament): Promise<AttachmentBuilder | null> {
  const real = await listMatches(context.db, tournament.id);
  const hasElimination = real.some((match) => ['main', 'upper', 'lower', 'playoff', 'grand_final'].includes(match.stage));
  // League formats (round robin, swiss, groups) have no tree once started: nothing to draw.
  if (!hasElimination && real.length > 0) return null;
  let tournamentMatches: Match[] = real;
  let teamList: Team[] = [];
  const nameMap = new Map<string, string>();
  if (hasElimination) {
    teamList = [...(await teamNames(context.db, real.flatMap((match) => [match.team1Id, match.team2Id]))).values()];
    for (const team of teamList) nameMap.set(team.id, team.name);
  } else {
    const entries = await listEntries(context.db, tournament.id, ['approved', 'pending']);
    teamList = entries.map((entry) => entry.team);
    const ids = entries.map((entry) => entry.teamId);
    for (const entry of entries) nameMap.set(entry.teamId, entry.team.name);
    const sample = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO', 'FOXTROT', 'GOLF', 'HOTEL'];
    while (ids.length < Math.min(8, Math.max(4, tournament.maxTeams))) {
      const id = `00000000-0000-4000-8000-${String(ids.length).padStart(12, '0')}`;
      nameMap.set(id, `Équipe ${sample[ids.length] ?? ids.length + 1}`);
      ids.push(id);
    }
    const planned = sortPlanned(planSingleElimination(ids));
    const keyToId = new Map(planned.map((plannedMatch, index) => [plannedMatch.key, `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`]));
    tournamentMatches = planned.map((plannedMatch, index) => ({
      id: keyToId.get(plannedMatch.key)!,
      number: index + 1,
      stage: plannedMatch.stage,
      round: plannedMatch.round,
      position: plannedMatch.position,
      groupIndex: null,
      bestOf: tournament.bestOf,
      team1Id: plannedMatch.team1,
      team2Id: plannedMatch.team2,
      score1: null,
      score2: null,
      winnerId: null,
      forfeit: false,
      status: plannedMatch.team1 && plannedMatch.team2 ? 'ready' : 'pending',
      nextMatchId: plannedMatch.next ? keyToId.get(plannedMatch.next.key)! : null,
      nextSlot: plannedMatch.next?.slot ?? null,
    })) as unknown as Match[];
  }
  const style = await bracketStyleFor(context, tournament, teamList);
  return pngAttachment(renderBracketImage(hasElimination ? tournament.name : `${tournament.name} · aperçu`, tournamentMatches, nameMap, style), 'bracket');
}
