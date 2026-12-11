import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type AttachmentBuilder, type EmbedBuilder } from 'discord.js';
import { renderTeamCard } from '../../cards/cards.js';
import { tryLoadImage } from '../../cards/draw.js';
import type { Team } from '../../db/schema.js';
import { colorToHex } from '../../lib/validation.js';
import { discordTime } from '../../lib/time.js';
import { achievement } from '../../services/achievementCatalog.js';
import { listAudit } from '../../services/audit.js';
import { listAwards } from '../../services/awards.js';
import { getMedia } from '../../services/media.js';
import { teamHonours, teamRank, teamStats } from '../../services/stats.js';
import { getRoster, recentTeamMatches, ROLE_LABELS, type RosterEntry } from '../../services/teams.js';
import { teamNames } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { customId } from '../types.js';
import { brandEmbed, field, matchLine, pngAttachment, truncate, winRate } from '../ui/embeds.js';

/** Players are shown by their Discord mention only. */
export function playerLabel(player: { userId: string }): string {
  return `<@${player.userId}>`;
}

export function rosterText(roster: RosterEntry[]): string {
  if (roster.length === 0) return '_Aucun membre_';
  const icon: Record<string, string> = { captain: '👑', player: '🎮', substitute: '🔁', coach: '🧠', manager: '💼', staff: '🛠️' };
  return roster
    .map((member) => `${icon[member.role]} ${playerLabel(member.player)} · ${ROLE_LABELS[member.role]}${member.player.position ? ` · ${member.player.position}` : ''}`)
    .join('\n');
}

export function teamButtons(team: Team) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('team', 'roster', team.id)).setLabel('Effectif').setEmoji('👥').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(customId('team', 'card', team.id)).setLabel('Carte d’équipe').setEmoji('🃏').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(customId('team', 'history', team.id)).setLabel('Historique').setEmoji('📜').setStyle(ButtonStyle.Secondary),
  );
}

/** Full team sheet: identity, roster, stats, ranking, honours, last results. */
export async function buildTeamProfile(context: AppContext, team: Team): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const [roster, stats, rank, awardRows, recent, logo, banner, honours] = await Promise.all([
    getRoster(context.db, team.id),
    teamStats(context.db, team.guildId, team.id),
    teamRank(context.db, team.guildId, team.id, team.game),
    listAwards(context.db, team.guildId, { teamId: team.id }),
    recentTeamMatches(context.db, team.guildId, team.id, 5),
    getMedia(context.db, team.guildId, team.logoMediaId),
    getMedia(context.db, team.guildId, team.bannerMediaId),
    teamHonours(context.db, team.guildId, team.id),
  ]);
  const captain = roster.find((member) => member.role === 'captain');
  const names = await teamNames(context.db, recent.flatMap((match) => [match.team1Id, match.team2Id]));
  // Titles are listed by tournament name; other achievements go to "Distinctions".
  const teamAwards = awardRows.filter((award) => !award.playerId && award.code !== 'CHAMPION' && award.code !== 'FINALIST');
  const counts = new Map<string, number>();
  for (const award of teamAwards) counts.set(award.code, (counts.get(award.code) ?? 0) + 1);
  const distinctions = [...counts.entries()].map(([code, count]) => `${achievement(code).emoji} ${achievement(code).name}${count > 1 ? ` ×${count}` : ''}`).join('\n');
  const titles = honours.filter((honour) => honour.place === 1).length;
  const honourLine = (honour: (typeof honours)[number]) =>
    `${honour.place === 1 ? '🏆' : '🥈'} **${honour.name}**${honour.completedAt ? ` · ${honour.completedAt.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}` : ''}`;
  const palmares = honours.length
    ? [`${titles} titre(s) · ${honours.length - titles} finale(s)`, ...honours.slice(0, 8).map(honourLine), ...(honours.length > 8 ? [`… et ${honours.length - 8} autre(s)`] : [])].join('\n')
    : `_Aucun titre pour le moment · ${stats.tournaments} tournoi(s) disputé(s)_`;
  const files: AttachmentBuilder[] = [];
  const embed = brandEmbed(team.primaryColor ?? undefined)
    .setTitle(`${team.name}${team.tag ? ` [${team.tag}]` : ''}`)
    .setDescription(truncate(team.description ?? '_Pas de description._', 600))
    .addFields(
      field('🎮 Jeu', team.game),
      field('👑 Capitaine', captain ? playerLabel(captain.player) : '—'),
      field('📅 Création', discordTime(team.createdAt, 'D')),
      field('📊 Bilan', `${stats.wins}V – ${stats.losses}D (${stats.played} matchs)`),
      field('🎯 Win rate', winRate(stats.winRate)),
      field('🏅 Classement', rank ? `#${rank.rank} sur ${rank.of} (${team.game})` : 'Non classée'),
      field('🏆 Palmarès', truncate(palmares, 1024), false),
      ...(distinctions ? [field('🎖️ Distinctions', truncate(distinctions, 1024), false)] : []),
      field(`👥 Effectif (${roster.length})`, truncate(rosterText(roster), 1024), false),
      field('🕹️ Derniers résultats', recent.length ? recent.map((match) => matchLine(match, names)).join('\n') : '_Aucun match enregistré_', false),
    );
  if (team.primaryColor !== null) embed.setAuthor({ name: `Couleurs ${colorToHex(team.primaryColor)}${team.secondaryColor !== null ? ` / ${colorToHex(team.secondaryColor)}` : ''}` });
  if (logo) {
    files.push(pngAttachment(logo.data, 'logo'));
    embed.setThumbnail('attachment://logo.png');
  }
  if (banner) {
    files.push(pngAttachment(banner.data, 'banner'));
    embed.setImage('attachment://banner.png');
  }
  return { embeds: [embed], files };
}

export async function buildTeamHistory(context: AppContext, team: Team): Promise<EmbedBuilder> {
  const logs = await listAudit(context.db, team.guildId, { targetType: 'team', targetId: team.id, limit: 20 });
  const label = (action: string, details: Record<string, unknown>): string => {
    const playerMention = details.player ? `<@${details.player as string}>` : '';
    switch (action) {
      case 'team.create':
        return `Création de l’équipe (capitaine <@${details.captain as string}>)`;
      case 'team.update':
        return `Modification : ${((details.fields as string[]) ?? []).join(', ')}`;
      case 'team.member_add':
        return `${playerMention} rejoint l’équipe (${ROLE_LABELS[details.role as keyof typeof ROLE_LABELS] ?? details.role})`;
      case 'team.member_remove':
        return `${playerMention} est retiré de l’équipe`;
      case 'team.member_leave':
        return `${playerMention} quitte l’équipe`;
      case 'team.member_role':
        return `${playerMention} : ${ROLE_LABELS[details.from as keyof typeof ROLE_LABELS] ?? details.from} → ${ROLE_LABELS[details.to as keyof typeof ROLE_LABELS] ?? details.to}`;
      case 'team.captain':
        return `Nouveau capitaine : <@${details.to as string}>`;
      case 'player.transfer':
        return `Transfert entrant : ${playerMention}`;
      case 'team.member_transfer_out':
        return `Transfert sortant : ${playerMention}`;
      case 'team.delete':
        return 'Équipe dissoute';
      default:
        return action;
    }
  };
  const lines = logs.map((log) => `${discordTime(log.createdAt, 'd')} · ${label(log.action, log.data)}`);
  return brandEmbed().setTitle(`📜 Historique — ${team.name}`).setDescription(lines.length ? lines.join('\n') : '_Aucun événement enregistré._');
}

export async function renderTeamCardFor(context: AppContext, team: Team, template: string): Promise<Buffer> {
  const [roster, stats, rank, awardRows, logo, banner, honours] = await Promise.all([
    getRoster(context.db, team.id),
    teamStats(context.db, team.guildId, team.id),
    teamRank(context.db, team.guildId, team.id, team.game),
    listAwards(context.db, team.guildId, { teamId: team.id }),
    getMedia(context.db, team.guildId, team.logoMediaId),
    getMedia(context.db, team.guildId, team.bannerMediaId),
    teamHonours(context.db, team.guildId, team.id),
  ]);
  const counts = new Map<string, number>();
  for (const award of awardRows.filter((award) => !award.playerId)) counts.set(award.code, (counts.get(award.code) ?? 0) + 1);
  return renderTeamCard(
    {
      name: team.name,
      tag: team.tag,
      game: team.game,
      logo: await tryLoadImage(logo?.data),
      banner: await tryLoadImage(banner?.data),
      primaryColor: team.primaryColor !== null ? colorToHex(team.primaryColor) : null,
      secondaryColor: team.secondaryColor !== null ? colorToHex(team.secondaryColor) : null,
      captain: roster.find((member) => member.role === 'captain')?.player.competitiveName ?? null,
      roster: roster.map((member) => ({ name: member.player.competitiveName, role: ROLE_LABELS[member.role] })),
      rank,
      stats: { played: stats.played, wins: stats.wins, losses: stats.losses, winRate: stats.winRate, titles: stats.titles, tournaments: stats.tournaments },
      awards: [...counts.entries()].map(([code, count]) => ({ code, count })),
      titles: honours.filter((honour) => honour.place === 1).map((honour) => honour.name),
      createdAt: team.createdAt,
    },
    template,
  );
}
