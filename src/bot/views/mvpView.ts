import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type EmbedBuilder, type MessageActionRowComponentBuilder } from 'discord.js';
import { EMBED_COLORS } from '../../cards/theme.js';
import type { Guild, MvpPoll } from '../../db/schema.js';
import { getGuild } from '../../services/guilds.js';
import { announce } from '../discord.js';
import { discordTime } from '../../lib/time.js';
import { closeMvpPoll, duePolls, pollCandidates, tallyPoll, type CloseResult } from '../../services/mvpVotes.js';
import { getMatch, getTournament, teamNames } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { cid } from '../types.js';
import { brandEmbed, truncate } from '../ui/embeds.js';

const bar = (share: number, width = 14) => `${'█'.repeat(Math.round(share * width))}${'░'.repeat(width - Math.round(share * width))}`;

async function pollTitle(ctx: AppContext, poll: MvpPoll): Promise<string> {
  const t = poll.tournamentId ? await getTournament(ctx.db, poll.guildId, poll.tournamentId) : undefined;
  if (poll.matchId) {
    const m = await getMatch(ctx.db, poll.guildId, poll.matchId).catch(() => null);
    const names = m ? await teamNames(ctx.db, [m.team1Id, m.team2Id]) : new Map();
    const vs = m ? `${names.get(m.team1Id!)?.name ?? '?'} vs ${names.get(m.team2Id!)?.name ?? '?'}` : 'match';
    return `MVP du match #${m?.number ?? '?'} — ${vs}${t ? ` (${t.name})` : ''}`;
  }
  return `MVP du tournoi — ${t?.name ?? '?'}`;
}

/** Public vote message: nominees + menu while open, results + winner once closed. */
export async function buildPollMessage(ctx: AppContext, poll: MvpPoll): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<MessageActionRowComponentBuilder>[] }> {
  const [title, nominees, tally] = await Promise.all([pollTitle(ctx, poll), pollCandidates(ctx.db, poll), tallyPoll(ctx.db, poll)]);
  if (poll.status === 'open') {
    const e = brandEmbed()
      .setTitle(`🗳️ ${title}`)
      .setDescription(
        truncate(
          [
            'Vote pour le joueur qui a fait la différence ! Un vote par membre, modifiable jusqu’à la fin.',
            '',
            ...nominees.map((p) => `• **${p.competitiveName}** <@${p.userId}>`),
            '',
            `⏳ Fin du vote ${discordTime(poll.closesAt, 'R')} · **${tally.total}** vote(s)`,
          ].join('\n'),
          4000,
        ),
      );
    const menu = new StringSelectMenuBuilder()
      .setCustomId(cid('mv', 'v', poll.id))
      .setPlaceholder('🏅 Choisis ton MVP')
      .addOptions(nominees.map((p) => ({ label: p.competitiveName.slice(0, 100), value: p.id, emoji: '🏅' })));
    return {
      embeds: [e],
      components: [
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu),
        new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
          new ButtonBuilder().setCustomId(cid('mv', 'close', poll.id)).setLabel('Clôturer (organisateurs)').setEmoji('🔒').setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }
  const winner = tally.rows[0];
  const lines = tally.rows.slice(0, 10).map((r, i) => {
    const share = tally.total ? r.votes / tally.total : 0;
    return `${i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : '▫️'} **${r.player.competitiveName}** \`${bar(share)}\` ${r.votes} (${Math.round(share * 100)}%)`;
  });
  const e = brandEmbed(EMBED_COLORS.gold)
    .setTitle(`🏅 ${title}`)
    .setDescription(
      truncate(
        winner
          ? [`👑 **${winner.player.competitiveName}** <@${winner.player.userId}> est élu MVP par la communauté !`, '', ...lines, '', `${tally.total} vote(s) au total.`].join('\n')
          : 'Vote clôturé sans aucun vote : pas de MVP élu.',
        4000,
      ),
    );
  return { embeds: [e], components: [] };
}

/** Public announcement of the elected MVP (best effort). */
export async function announceMvp(ctx: AppContext, g: Guild, res: CloseResult): Promise<void> {
  if (!res.winner) return;
  try {
    const title = await pollTitle(ctx, res.poll);
    const votes = res.tally.rows[0]?.votes ?? 0;
    await announce(ctx, g, {
      content: `<@${res.winner.userId}>`,
      embeds: [
        brandEmbed(EMBED_COLORS.gold)
          .setTitle(`🏅 ${res.winner.competitiveName} élu ${title.split(' — ')[0]} !`)
          .setDescription(`${title.split(' — ')[1] ?? ''}\n**${votes}** vote(s) sur ${res.tally.total}. ${res.awarded ? 'Le badge a été ajouté à son profil.' : ''}`),
      ],
      allowedMentions: { users: [res.winner.userId] },
    });
  } catch (e) {
    ctx.logger.warn({ err: e }, 'mvp announcement failed');
  }
}

/** Closes votes whose time is up, updates their message and announces the MVP. */
export async function closeDuePolls(ctx: AppContext): Promise<number> {
  let closed = 0;
  for (const poll of await duePolls(ctx.db)) {
    const res = await closeMvpPoll(ctx.db, null, poll.guildId, poll.id).catch(() => null);
    if (!res) continue;
    closed++;
    if (poll.channelId && poll.messageId) {
      const channel = await ctx.client.channels.fetch(poll.channelId).catch(() => null);
      if (channel?.isTextBased()) await channel.messages.edit(poll.messageId, await buildPollMessage(ctx, res.poll)).catch(() => null);
    }
    const g = await getGuild(ctx.db, poll.guildId);
    if (g && !g.leftAt) await announceMvp(ctx, g, res);
  }
  return closed;
}
