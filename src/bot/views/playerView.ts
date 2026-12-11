import type { AttachmentBuilder, EmbedBuilder, User } from 'discord.js';
import { renderPlayerCard } from '../../cards/cards.js';
import { tryLoadImage } from '../../cards/draw.js';
import type { Player } from '../../db/schema.js';
import { colorToHex, countryFlag, countryName } from '../../lib/validation.js';
import { discordTime } from '../../lib/time.js';
import { achievement } from '../../services/achievementCatalog.js';
import { listAwards } from '../../services/awards.js';
import { getMedia } from '../../services/media.js';
import { getActiveMemberships, rosterMembership } from '../../services/players.js';
import { playerStats, type StatsFilter } from '../../services/stats.js';
import { ROLE_LABELS, transferHistory } from '../../services/teams.js';
import { getTournament, teamNames } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { brandEmbed, field, pngAttachment, truncate, winRate } from '../ui/embeds.js';

export async function buildPlayerProfile(context: AppContext, player: Player, user: User | null): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const [memberships, stats, awardRows] = await Promise.all([
    getActiveMemberships(context.db, player.guildId, player.id),
    playerStats(context.db, player.guildId, player.id),
    listAwards(context.db, player.guildId, { playerId: player.id }),
  ]);
  const roster = rosterMembership(memberships);
  const staff = memberships.filter((membership) => membership !== roster);
  const counts = new Map<string, number>();
  for (const award of awardRows) counts.set(award.code, (counts.get(award.code) ?? 0) + 1);
  const badges = [...counts.entries()].map(([code, count]) => `${achievement(code).emoji} ${achievement(code).name}${count > 1 ? ` ×${count}` : ''}`).join(' · ');
  const embed = brandEmbed(roster?.team.primaryColor ?? undefined)
    .setTitle(`${player.competitiveName}${player.jerseyNumber !== null ? ` #${player.jerseyNumber}` : ''}`)
    .setDescription(`${player.bio ? `${truncate(player.bio, 200)}\n` : ''}<@${player.userId}>`)
    .addFields(
      field('🛡️ Équipe', roster ? `**${roster.team.name}** · ${ROLE_LABELS[roster.role]}` : 'Agent libre'),
      field('🎮 Jeu principal', player.mainGame ?? '—'),
      field('🎯 Poste', player.position ?? '—'),
      field('🌍 Nationalité', player.nationality ? `${countryFlag(player.nationality)} ${countryName(player.nationality)}` : '—'),
      field('⭐ Note', player.rating !== null ? `${player.rating}/99` : '—'),
      field('📅 Profil créé', discordTime(player.createdAt, 'D')),
      field('📊 Matchs', `${stats.played} (${stats.wins}V – ${stats.losses}D)`),
      field('🎯 Win rate', winRate(stats.winRate)),
      field('🏆 Titres', `${stats.titles} · ${stats.finals} finale(s)`),
      field('🌟 MVP', stats.mvps),
      field('🏟️ Tournois', stats.tournaments),
      field('👑 Comme capitaine', stats.captainPlayed ? `${stats.captainWins}V / ${stats.captainPlayed}` : '—'),
    );
  if (staff.length) embed.addFields(field('💼 Staff', staff.map((membership) => `${ROLE_LABELS[membership.role]} · ${membership.team.name}`).join('\n'), false));
  if (badges) embed.addFields(field('🏅 Récompenses', badges, false));
  const files: AttachmentBuilder[] = [];
  const photo = await getMedia(context.db, player.guildId, player.avatarMediaId);
  if (photo) {
    files.push(pngAttachment(photo.data, 'photo'));
    embed.setThumbnail('attachment://photo.png');
  } else {
    const avatar = user?.displayAvatarURL({ size: 256, extension: 'png' });
    if (avatar) embed.setThumbnail(avatar);
  }
  return { embeds: [embed], files };
}

export async function buildPlayerHistory(context: AppContext, player: Player): Promise<EmbedBuilder> {
  const transfers = await transferHistory(context.db, player.guildId, player.id);
  const names = await teamNames(context.db, transfers.flatMap((transfer) => [transfer.fromTeamId, transfer.toTeamId]));
  const awardRows = await listAwards(context.db, player.guildId, { playerId: player.id });
  const titles = awardRows.filter((award) => ['CHAMPION', 'FINALIST', 'TOURNAMENT_MVP', 'UNDEFEATED'].includes(award.code));
  const tournamentNames = new Map<string, string>();
  for (const id of new Set(titles.map((award) => award.tournamentId).filter((tournamentId): tournamentId is string => !!tournamentId))) {
    const transfer = await getTournament(context.db, player.guildId, id);
    if (transfer) tournamentNames.set(id, transfer.name);
  }
  const where = (id: string | null) => (id && tournamentNames.has(id) ? ` — **${tournamentNames.get(id)}**` : '');
  return brandEmbed()
    .setTitle(`📜 Parcours — ${player.competitiveName}`)
    .addFields(
      field('🔁 Transferts', transfers.length ? transfers.map((transfer) => `${discordTime(transfer.createdAt, 'd')} · ${transfer.fromTeamId ? (names.get(transfer.fromTeamId)?.name ?? '?') : 'Agent libre'} → **${transfer.toTeamId ? (names.get(transfer.toTeamId)?.name ?? '?') : '—'}**`).join('\n') : '_Aucun transfert_', false),
      field('🏆 Compétitions', titles.length ? titles.map((award) => `${discordTime(award.createdAt, 'd')} · ${achievement(award.code).emoji} ${achievement(award.code).name}${where(award.tournamentId)}`).join('\n') : '_Aucun titre pour le moment_', false),
    );
}

export async function renderPlayerCardFor(context: AppContext, player: Player, user: User | null, template: string, edition?: string | null, filter: StatsFilter = {}): Promise<Buffer> {
  const [memberships, stats, awardRows, photoMedia] = await Promise.all([
    getActiveMemberships(context.db, player.guildId, player.id),
    playerStats(context.db, player.guildId, player.id, filter),
    listAwards(context.db, player.guildId, { playerId: player.id }),
    getMedia(context.db, player.guildId, player.avatarMediaId),
  ]);
  const roster = rosterMembership(memberships);
  const logoMedia = roster ? await getMedia(context.db, player.guildId, roster.team.logoMediaId) : undefined;
  const photo = (await tryLoadImage(photoMedia?.data)) ?? (await tryLoadImage(user?.displayAvatarURL({ size: 512, extension: 'png' })));
  const counts = new Map<string, number>();
  for (const award of awardRows) counts.set(award.code, (counts.get(award.code) ?? 0) + 1);
  return renderPlayerCard(
    {
      name: player.competitiveName,
      photo,
      teamName: roster?.team.name ?? null,
      teamTag: roster?.team.tag ?? null,
      teamLogo: await tryLoadImage(logoMedia?.data),
      teamColor: roster?.team.primaryColor != null ? colorToHex(roster.team.primaryColor) : null,
      game: player.mainGame ?? roster?.team.game ?? null,
      position: player.position,
      nationality: player.nationality,
      number: player.jerseyNumber,
      rating: player.rating,
      stats: { played: stats.played, wins: stats.wins, winRate: stats.winRate, titles: stats.titles, mvps: stats.mvps, tournaments: stats.tournaments },
      awards: [...counts.entries()].map(([code, count]) => ({ code, count })),
      edition: edition ?? null,
    },
    template,
  );
}
