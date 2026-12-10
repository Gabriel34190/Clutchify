import { EmbedBuilder } from 'discord.js';
import { FOOTER, truncate } from '../../bot/ui/embeds.js';
import type { PlayerStats } from './types.js';

/** One embed layout for every game, so `/lol stats`, `/cs2 stats`… feel like one product. */
export function buildStatsEmbed(s: PlayerStats): EmbedBuilder {
  const e = new EmbedBuilder()
    .setColor(s.game.color)
    .setAuthor({ name: `${s.game.emoji ? `${s.game.emoji} ` : ''}${s.game.name}` })
    .setTitle(truncate(s.player.name, 256))
    .setTimestamp(new Date());

  if (s.player.profileUrl) e.setURL(s.player.profileUrl);
  if (s.player.avatarUrl) e.setThumbnail(s.player.avatarUrl);

  const head: string[] = [];
  if (s.player.subtitle) head.push(s.player.subtitle);
  if (s.player.level !== undefined) head.push(`Niveau **${s.player.level}**`);
  if (s.rank) head.push(`🏅 **${s.rank.label}**${s.rank.detail ? ` · ${s.rank.detail}` : ''}`);
  if (head.length) e.setDescription(head.join('\n'));
  if (s.rank?.iconUrl && !s.player.avatarUrl) e.setThumbnail(s.rank.iconUrl);

  for (const section of s.sections.slice(0, 25)) {
    if (section.lines.length === 0) continue;
    const value = section.lines.map((l) => `${l.label} : **${l.value}**`).join('\n');
    e.addFields({ name: truncate(section.title, 256), value: truncate(value, 1024), inline: section.inline ?? false });
  }

  const source = `Source : ${s.source.name}${s.source.official ? '' : ' (non officiel)'}`;
  e.setFooter({ text: truncate([source, s.source.disclaimer, FOOTER].filter(Boolean).join(' • '), 2048) });
  return e;
}

/** Formatting helpers shared by the game modules. */
export const fmt = {
  int: (n: number) => Math.round(n).toLocaleString('fr-FR'),
  dec: (n: number, digits = 2) => n.toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  pct: (n: number, digits = 1) => `${n.toLocaleString('fr-FR', { maximumFractionDigits: digits })} %`,
  hours: (minutes: number) => `${Math.round(minutes / 60).toLocaleString('fr-FR')} h`,
};
