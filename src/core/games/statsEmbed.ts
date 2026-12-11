import { EmbedBuilder } from 'discord.js';
import { FOOTER, truncate } from '../../bot/ui/embeds.js';
import type { PlayerStats } from './types.js';

/** One embed layout for every game, so `/lol stats`, `/cs2 stats`… feel like one product. */
export function buildStatsEmbed(stats: PlayerStats): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(stats.game.color)
    .setAuthor({ name: `${stats.game.emoji ? `${stats.game.emoji} ` : ''}${stats.game.name}` })
    .setTitle(truncate(stats.player.name, 256))
    .setTimestamp(new Date());

  if (stats.player.profileUrl) embed.setURL(stats.player.profileUrl);
  if (stats.player.avatarUrl) embed.setThumbnail(stats.player.avatarUrl);

  const head: string[] = [];
  if (stats.player.subtitle) head.push(stats.player.subtitle);
  if (stats.player.level !== undefined) head.push(`Niveau **${stats.player.level}**`);
  if (stats.rank) head.push(`🏅 **${stats.rank.label}**${stats.rank.detail ? ` · ${stats.rank.detail}` : ''}`);
  if (head.length) embed.setDescription(head.join('\n'));
  if (stats.rank?.iconUrl && !stats.player.avatarUrl) embed.setThumbnail(stats.rank.iconUrl);

  for (const section of stats.sections.slice(0, 25)) {
    if (section.lines.length === 0) continue;
    const value = section.lines.map((line) => `${line.label} : **${line.value}**`).join('\n');
    embed.addFields({ name: truncate(section.title, 256), value: truncate(value, 1024), inline: section.inline ?? false });
  }

  const source = `Source : ${stats.source.name}${stats.source.official ? '' : ' (non officiel)'}`;
  embed.setFooter({ text: truncate([source, stats.source.disclaimer, FOOTER].filter(Boolean).join(' • '), 2048) });
  return embed;
}

/** Formatting helpers shared by the game modules. */
export const formatStat = {
  integer: (value: number) => Math.round(value).toLocaleString('fr-FR'),
  decimal: (value: number, digits = 2) => value.toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits }),
  percent: (value: number, digits = 1) => `${value.toLocaleString('fr-FR', { maximumFractionDigits: digits })} %`,
  hours: (minutes: number) => `${Math.round(minutes / 60).toLocaleString('fr-FR')} h`,
};
