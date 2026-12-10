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
import { cid } from '../types.js';
import { brandEmbed, field, matchLine, pngAttachment, truncate, winRate } from '../ui/embeds.js';

/** Players are shown by their Discord mention only. */
export function playerLabel(p: { userId: string }): string {
  return `<@${p.userId}>`;
}

export function rosterText(roster: RosterEntry[]): string {
  if (roster.length === 0) return '_Aucun membre_';
  const icon: Record<string, string> = { captain: '👑', player: '🎮', substitute: '🔁', coach: '🧠', manager: '💼', staff: '🛠️' };
  return roster
    .map((r) => `${icon[r.role]} ${playerLabel(r.player)} · ${ROLE_LABELS[r.role]}${r.player.position ? ` · ${r.player.position}` : ''}`)
    .join('\n');
}

export function teamButtons(team: Team) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('team', 'roster', team.id)).setLabel('Effectif').setEmoji('👥').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(cid('team', 'card', team.id)).setLabel('Carte d’équipe').setEmoji('🃏').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(cid('team', 'history', team.id)).setLabel('Historique').setEmoji('📜').setStyle(ButtonStyle.Secondary),
  );
}

/** Full team sheet: identity, roster, stats, ranking, honours, last results. */
export async function buildTeamProfile(ctx: AppContext, team: Team): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const [roster, stats, rank, awardRows, recent, logo, banner, honours] = await Promise.all([
    getRoster(ctx.db, team.id),
    teamStats(ctx.db, team.guildId, team.id),
    teamRank(ctx.db, team.guildId, team.id, team.game),
    listAwards(ctx.db, team.guildId, { teamId: team.id }),
    recentTeamMatches(ctx.db, team.guildId, team.id, 5),
    getMedia(ctx.db, team.guildId, team.logoMediaId),
    getMedia(ctx.db, team.guildId, team.bannerMediaId),
    teamHonours(ctx.db, team.guildId, team.id),
  ]);
  const captain = roster.find((r) => r.role === 'captain');
  const names = await teamNames(ctx.db, recent.flatMap((m) => [m.team1Id, m.team2Id]));
  // Titles are listed by tournament name; other achievements go to "Distinctions".
  const teamAwards = awardRows.filter((a) => !a.playerId && a.code !== 'CHAMPION' && a.code !== 'FINALIST');
  const counts = new Map<string, number>();
  for (const a of teamAwards) counts.set(a.code, (counts.get(a.code) ?? 0) + 1);
  const distinctions = [...counts.entries()].map(([code, n]) => `${achievement(code).emoji} ${achievement(code).name}${n > 1 ? ` ×${n}` : ''}`).join('\n');
  const titles = honours.filter((h) => h.place === 1).length;
  const honourLine = (h: (typeof honours)[number]) =>
    `${h.place === 1 ? '🏆' : '🥈'} **${h.name}**${h.completedAt ? ` · ${h.completedAt.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}` : ''}`;
  const palmares = honours.length
    ? [`${titles} titre(s) · ${honours.length - titles} finale(s)`, ...honours.slice(0, 8).map(honourLine), ...(honours.length > 8 ? [`… et ${honours.length - 8} autre(s)`] : [])].join('\n')
    : `_Aucun titre pour le moment · ${stats.tournaments} tournoi(s) disputé(s)_`;
  const files: AttachmentBuilder[] = [];
  const e = brandEmbed(team.primaryColor ?? undefined)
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
      field('🕹️ Derniers résultats', recent.length ? recent.map((m) => matchLine(m, names)).join('\n') : '_Aucun match enregistré_', false),
    );
  if (team.primaryColor !== null) e.setAuthor({ name: `Couleurs ${colorToHex(team.primaryColor)}${team.secondaryColor !== null ? ` / ${colorToHex(team.secondaryColor)}` : ''}` });
  if (logo) {
    files.push(pngAttachment(logo.data, 'logo'));
    e.setThumbnail('attachment://logo.png');
  }
  if (banner) {
    files.push(pngAttachment(banner.data, 'banner'));
    e.setImage('attachment://banner.png');
  }
  return { embeds: [e], files };
}

export async function buildTeamHistory(ctx: AppContext, team: Team): Promise<EmbedBuilder> {
  const logs = await listAudit(ctx.db, team.guildId, { targetType: 'team', targetId: team.id, limit: 20 });
  const label = (a: string, d: Record<string, unknown>): string => {
    const p = d.player ? `<@${d.player as string}>` : '';
    switch (a) {
      case 'team.create':
        return `Création de l’équipe (capitaine <@${d.captain as string}>)`;
      case 'team.update':
        return `Modification : ${((d.fields as string[]) ?? []).join(', ')}`;
      case 'team.member_add':
        return `${p} rejoint l’équipe (${ROLE_LABELS[d.role as keyof typeof ROLE_LABELS] ?? d.role})`;
      case 'team.member_remove':
        return `${p} est retiré de l’équipe`;
      case 'team.member_leave':
        return `${p} quitte l’équipe`;
      case 'team.member_role':
        return `${p} : ${ROLE_LABELS[d.from as keyof typeof ROLE_LABELS] ?? d.from} → ${ROLE_LABELS[d.to as keyof typeof ROLE_LABELS] ?? d.to}`;
      case 'team.captain':
        return `Nouveau capitaine : <@${d.to as string}>`;
      case 'player.transfer':
        return `Transfert entrant : ${p}`;
      case 'team.member_transfer_out':
        return `Transfert sortant : ${p}`;
      case 'team.delete':
        return 'Équipe dissoute';
      default:
        return a;
    }
  };
  const lines = logs.map((l) => `${discordTime(l.createdAt, 'd')} · ${label(l.action, l.data)}`);
  return brandEmbed().setTitle(`📜 Historique — ${team.name}`).setDescription(lines.length ? lines.join('\n') : '_Aucun événement enregistré._');
}

export async function renderTeamCardFor(ctx: AppContext, team: Team, template: string): Promise<Buffer> {
  const [roster, stats, rank, awardRows, logo, banner, honours] = await Promise.all([
    getRoster(ctx.db, team.id),
    teamStats(ctx.db, team.guildId, team.id),
    teamRank(ctx.db, team.guildId, team.id, team.game),
    listAwards(ctx.db, team.guildId, { teamId: team.id }),
    getMedia(ctx.db, team.guildId, team.logoMediaId),
    getMedia(ctx.db, team.guildId, team.bannerMediaId),
    teamHonours(ctx.db, team.guildId, team.id),
  ]);
  const counts = new Map<string, number>();
  for (const a of awardRows.filter((x) => !x.playerId)) counts.set(a.code, (counts.get(a.code) ?? 0) + 1);
  return renderTeamCard(
    {
      name: team.name,
      tag: team.tag,
      game: team.game,
      logo: await tryLoadImage(logo?.data),
      banner: await tryLoadImage(banner?.data),
      primaryColor: team.primaryColor !== null ? colorToHex(team.primaryColor) : null,
      secondaryColor: team.secondaryColor !== null ? colorToHex(team.secondaryColor) : null,
      captain: roster.find((r) => r.role === 'captain')?.player.competitiveName ?? null,
      roster: roster.map((r) => ({ name: r.player.competitiveName, role: ROLE_LABELS[r.role] })),
      rank,
      stats: { played: stats.played, wins: stats.wins, losses: stats.losses, winRate: stats.winRate, titles: stats.titles, tournaments: stats.tournaments },
      awards: [...counts.entries()].map(([code, count]) => ({ code, count })),
      titles: honours.filter((h) => h.place === 1).map((h) => h.name),
      createdAt: team.createdAt,
    },
    template,
  );
}
