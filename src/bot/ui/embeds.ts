import { AttachmentBuilder, EmbedBuilder, type APIEmbedField } from 'discord.js';
import { EMBED_COLORS, BRAND } from '../../cards/theme.js';
import type { Match, Team } from '../../db/schema.js';
import { discordTime } from '../../lib/time.js';
import { formatRoundScores } from '../../services/roundScore.js';

export const FOOTER = `${BRAND.name} • ${BRAND.slogan}`;

export function brandEmbed(color: number = EMBED_COLORS.brand): EmbedBuilder {
  return new EmbedBuilder().setColor(color).setFooter({ text: FOOTER }).setTimestamp(new Date());
}

export function successEmbed(title: string, description?: string): EmbedBuilder {
  const embed = brandEmbed(EMBED_COLORS.success).setTitle(`✅ ${title}`);
  return description ? embed.setDescription(description) : embed;
}

export function errorEmbed(description: string, title = 'Action impossible'): EmbedBuilder {
  return brandEmbed(EMBED_COLORS.danger).setTitle(`⛔ ${title}`).setDescription(description);
}

export function infoEmbed(title: string, description?: string): EmbedBuilder {
  const embed = brandEmbed().setTitle(title);
  return description ? embed.setDescription(description) : embed;
}

export function warningEmbed(title: string, description: string): EmbedBuilder {
  return brandEmbed(EMBED_COLORS.warning).setTitle(`⚠️ ${title}`).setDescription(description);
}

export function pngAttachment(data: Buffer, name: string): AttachmentBuilder {
  return new AttachmentBuilder(data, { name: `${name.replace(/[^a-z0-9_-]/gi, '_').slice(0, 60) || 'image'}.png` });
}

export function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

export function field(name: string, value: string | number, inline = true): APIEmbedField {
  return { name, value: truncate(String(value) || '—', 1024), inline };
}

export function winRate(rate: number | null): string {
  return rate === null ? '—' : `${rate.toLocaleString('fr-FR')} %`;
}

export const MEDALS = ['🥇', '🥈', '🥉'];
export const rankLabel = (index: number) => MEDALS[index] ?? `\`${String(index + 1).padStart(2, ' ')}.\``;

export const STAGE_LABELS: Record<Match['stage'], string> = {
  main: 'Tableau',
  upper: 'Winner bracket',
  lower: 'Loser bracket',
  grand_final: 'Grande finale',
  grand_final_reset: 'Revanche de la grande finale',
  group: 'Groupe',
  swiss: 'Ronde suisse',
  playoff: 'Playoffs',
};

export function groupName(groupIndex: number | null): string {
  return groupIndex === null ? '' : `Groupe ${String.fromCharCode(65 + groupIndex)}`;
}

export function roundLabel(match: Match): string {
  if (match.stage === 'grand_final' || match.stage === 'grand_final_reset') return STAGE_LABELS[match.stage];
  if (match.stage === 'group') return `${groupName(match.groupIndex)} · J${match.round}`;
  if (match.stage === 'swiss') return `Ronde ${match.round}`;
  if (match.stage === 'lower') return `Loser R${match.round}`;
  if (match.stage === 'upper') return `Winner R${match.round}`;
  return `${match.stage === 'playoff' ? 'Playoffs ' : ''}Tour ${match.round}`;
}

export function teamLabel(teams: Map<string, Team>, id: string | null): string {
  if (!id) return '_À déterminer_';
  const team = teams.get(id);
  return team ? `**${team.name}**` : '_Équipe supprimée_';
}

const STATUS_ICON: Record<Match['status'], string> = {
  pending: '⏳',
  ready: '🎮',
  reported: '📝',
  completed: '✅',
  cancelled: '🚫',
};

export function matchLine(match: Match, teams: Map<string, Team>): string {
  const team1Label = teamLabel(teams, match.team1Id);
  const team2Label = match.team2Id ? teamLabel(teams, match.team2Id) : '_exempt_';
  let score = 'vs';
  if (match.status === 'completed') {
    if (!match.team2Id) score = '— exempt';
    else if (match.forfeit) score = match.winnerId === match.team1Id ? 'W – FF' : 'FF – W';
    else if (match.score1 === null || match.score2 === null) score = match.winnerId === match.team1Id ? 'V – D' : 'D – V';
    else score = `${match.score1} – ${match.score2}${match.roundScores?.length ? ` (${formatRoundScores(match.roundScores)})` : ''}`;
  } else if (match.status === 'reported') {
    score = `${match.reportedScore1} – ${match.reportedScore2}${match.reportedRoundScores?.length ? ` (${formatRoundScores(match.reportedRoundScores)})` : ''} _(à confirmer)_`;
  }
  const when = match.scheduledAt && match.status !== 'completed' ? ` · ${discordTime(match.scheduledAt, 'f')}` : '';
  return `${STATUS_ICON[match.status]} \`#${match.number}\` ${team1Label} ${score} ${team2Label}${match.bestOf > 1 ? ` · Bo${match.bestOf}` : ''}${when}`;
}
