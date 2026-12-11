import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type EmbedBuilder, type MessageActionRowComponentBuilder } from 'discord.js';
import { EMBED_COLORS } from '../../cards/theme.js';
import type { Guild, MvpPoll } from '../../db/schema.js';
import { getGuild } from '../../services/guilds.js';
import { announce } from '../discord.js';
import { discordTime } from '../../lib/time.js';
import { closeMvpPoll, duePolls, pollCandidates, tallyPoll, type CloseResult } from '../../services/mvpVotes.js';
import { getMatch, getTournament, teamNames } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { customId } from '../types.js';
import { brandEmbed, truncate } from '../ui/embeds.js';

const bar = (share: number, width = 14) => `${'█'.repeat(Math.round(share * width))}${'░'.repeat(width - Math.round(share * width))}`;

async function pollTitle(context: AppContext, poll: MvpPoll): Promise<string> {
  const tournament = poll.tournamentId ? await getTournament(context.db, poll.guildId, poll.tournamentId) : undefined;
  if (poll.matchId) {
    const match = await getMatch(context.db, poll.guildId, poll.matchId).catch(() => null);
    const names = match ? await teamNames(context.db, [match.team1Id, match.team2Id]) : new Map();
    const matchup = match ? `${names.get(match.team1Id!)?.name ?? '?'} vs ${names.get(match.team2Id!)?.name ?? '?'}` : 'match';
    return `MVP du match #${match?.number ?? '?'} — ${matchup}${tournament ? ` (${tournament.name})` : ''}`;
  }
  return `MVP du tournoi — ${tournament?.name ?? '?'}`;
}

/** Public vote message: nominees + menu while open, results + winner once closed. */
export async function buildPollMessage(context: AppContext, poll: MvpPoll): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<MessageActionRowComponentBuilder>[] }> {
  const [title, nominees, tally] = await Promise.all([pollTitle(context, poll), pollCandidates(context.db, poll), tallyPoll(context.db, poll)]);
  if (poll.status === 'open') {
    const embed = brandEmbed()
      .setTitle(`🗳️ ${title}`)
      .setDescription(
        truncate(
          [
            'Vote pour le joueur qui a fait la différence ! Un vote par membre, modifiable jusqu’à la fin.',
            '',
            ...nominees.map((player) => `• **${player.competitiveName}** <@${player.userId}>`),
            '',
            `⏳ Fin du vote ${discordTime(poll.closesAt, 'R')} · **${tally.total}** vote(s)`,
          ].join('\n'),
          4000,
        ),
      );
    const menu = new StringSelectMenuBuilder()
      .setCustomId(customId('mv', 'v', poll.id))
      .setPlaceholder('🏅 Choisis ton MVP')
      .addOptions(nominees.map((player) => ({ label: player.competitiveName.slice(0, 100), value: player.id, emoji: '🏅' })));
    return {
      embeds: [embed],
      components: [
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu),
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new ButtonBuilder().setCustomId(customId('mv', 'close', poll.id)).setLabel('Clôturer (organisateurs)').setEmoji('🔒').setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }
  const winner = tally.rows[0];
  const lines = tally.rows.slice(0, 10).map((row, index) => {
    const share = tally.total ? row.votes / tally.total : 0;
    return `${index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : '▫️'} **${row.player.competitiveName}** \`${bar(share)}\` ${row.votes} (${Math.round(share * 100)}%)`;
  });
  const embed = brandEmbed(EMBED_COLORS.gold)
    .setTitle(`🏅 ${title}`)
    .setDescription(
      truncate(
        winner
          ? [`👑 **${winner.player.competitiveName}** <@${winner.player.userId}> est élu MVP par la communauté !`, '', ...lines, '', `${tally.total} vote(s) au total.`].join('\n')
          : 'Vote clôturé sans aucun vote : pas de MVP élu.',
        4000,
      ),
    );
  return { embeds: [embed], components: [] };
}

/** Public announcement of the elected MVP (best effort). */
export async function announceMvp(context: AppContext, guildSettings: Guild, result: CloseResult): Promise<void> {
  if (!result.winner) return;
  try {
    const title = await pollTitle(context, result.poll);
    const votes = result.tally.rows[0]?.votes ?? 0;
    await announce(context, guildSettings, {
      content: `<@${result.winner.userId}>`,
      embeds: [
        brandEmbed(EMBED_COLORS.gold)
          .setTitle(`🏅 ${result.winner.competitiveName} élu ${title.split(' — ')[0]} !`)
          .setDescription(`${title.split(' — ')[1] ?? ''}\n**${votes}** vote(s) sur ${result.tally.total}. ${result.awarded ? 'Le badge a été ajouté à son profil.' : ''}`),
      ],
      allowedMentions: { users: [result.winner.userId] },
    });
  } catch (error) {
    context.logger.warn({ err: error }, 'mvp announcement failed');
  }
}

/** Closes votes whose time is up, updates their message and announces the MVP. */
export async function closeDuePolls(context: AppContext): Promise<number> {
  let closed = 0;
  for (const poll of await duePolls(context.db)) {
    const result = await closeMvpPoll(context.db, null, poll.guildId, poll.id).catch(() => null);
    if (!result) continue;
    closed++;
    if (poll.channelId && poll.messageId) {
      const channel = await context.client.channels.fetch(poll.channelId).catch(() => null);
      if (channel?.isTextBased()) await channel.messages.edit(poll.messageId, await buildPollMessage(context, result.poll)).catch(() => null);
    }
    const guildSettings = await getGuild(context.db, poll.guildId);
    if (guildSettings && !guildSettings.leftAt) await announceMvp(context, guildSettings, result);
  }
  return closed;
}
