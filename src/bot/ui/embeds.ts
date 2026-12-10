import { AttachmentBuilder, EmbedBuilder, type APIEmbedField } from 'discord.js';
import { EMBED_COLORS, BRAND } from '../../cards/theme.js';
import type { Match, Team } from '../../db/schema.js';
import { discordTime } from '../../lib/time.js';

export const FOOTER = `${BRAND.name} • ${BRAND.slogan}`;

export function brandEmbed(color: number = EMBED_COLORS.brand): EmbedBuilder {
  return new EmbedBuilder().setColor(color).setFooter({ text: FOOTER }).setTimestamp(new Date());
}

export function successEmbed(title: string, description?: string): EmbedBuilder {
  const e = brandEmbed(EMBED_COLORS.success).setTitle(`✅ ${title}`);
  return description ? e.setDescription(description) : e;
}

export function errorEmbed(description: string, title = 'Action impossible'): EmbedBuilder {
  return brandEmbed(EMBED_COLORS.danger).setTitle(`⛔ ${title}`).setDescription(description);
}

export function infoEmbed(title: string, description?: string): EmbedBuilder {
  const e = brandEmbed().setTitle(title);
  return description ? e.setDescription(description) : e;
}

export function warningEmbed(title: string, description: string): EmbedBuilder {
  return brandEmbed(EMBED_COLORS.warning).setTitle(`⚠️ ${title}`).setDescription(description);
}

export function pngAttachment(data: Buffer, name: string): AttachmentBuilder {
  return new AttachmentBuilder(data, { name: `${name.replace(/[^a-z0-9_-]/gi, '_').slice(0, 60) || 'image'}.png` });
}

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function field(name: string, value: string | number, inline = true): APIEmbedField {
  return { name, value: truncate(String(value) || '—', 1024), inline };
}

export function winRate(rate: number | null): string {
  return rate === null ? '—' : `${rate.toLocaleString('fr-FR')} %`;
}

export const MEDALS = ['🥇', '🥈', '🥉'];
export const rankLabel = (i: number) => MEDALS[i] ?? `\`${String(i + 1).padStart(2, ' ')}.\``;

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

export function groupName(i: number | null): string {
  return i === null ? '' : `Groupe ${String.fromCharCode(65 + i)}`;
}

export function roundLabel(m: Match): string {
  if (m.stage === 'grand_final' || m.stage === 'grand_final_reset') return STAGE_LABELS[m.stage];
  if (m.stage === 'group') return `${groupName(m.groupIndex)} · J${m.round}`;
  if (m.stage === 'swiss') return `Ronde ${m.round}`;
  if (m.stage === 'lower') return `Loser R${m.round}`;
  if (m.stage === 'upper') return `Winner R${m.round}`;
  return `${m.stage === 'playoff' ? 'Playoffs ' : ''}Tour ${m.round}`;
}

export function teamLabel(teams: Map<string, Team>, id: string | null): string {
  if (!id) return '_À déterminer_';
  const t = teams.get(id);
  return t ? `**${t.name}**` : '_Équipe supprimée_';
}

const STATUS_ICON: Record<Match['status'], string> = {
  pending: '⏳',
  ready: '🎮',
  reported: '📝',
  completed: '✅',
  cancelled: '🚫',
};

export function matchLine(m: Match, teams: Map<string, Team>): string {
  const a = teamLabel(teams, m.team1Id);
  const b = m.team2Id ? teamLabel(teams, m.team2Id) : '_exempt_';
  let score = 'vs';
  if (m.status === 'completed') {
    if (!m.team2Id) score = '— exempt';
    else if (m.forfeit) score = m.winnerId === m.team1Id ? 'W – FF' : 'FF – W';
    else if (m.score1 === null || m.score2 === null) score = m.winnerId === m.team1Id ? 'V – D' : 'D – V';
    else score = `${m.score1} – ${m.score2}`;
  } else if (m.status === 'reported') {
    score = `${m.reportedScore1} – ${m.reportedScore2} _(à confirmer)_`;
  }
  const when = m.scheduledAt && m.status !== 'completed' ? ` · ${discordTime(m.scheduledAt, 'f')}` : '';
  return `${STATUS_ICON[m.status]} \`#${m.number}\` ${a} ${score} ${b}${m.bestOf > 1 ? ` · Bo${m.bestOf}` : ''}${when}`;
}
