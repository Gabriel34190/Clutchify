import { EMBED_COLORS } from '../cards/theme.js';
import { discordTime } from '../lib/time.js';
import { purgeAuditOlderThan } from '../services/audit.js';
import { claimReminder, dueReminders, listRegistrations } from '../services/events.js';
import { getGuild, purgeLeftGuilds } from '../services/guilds.js';
import type { AppContext } from '../bot/context.js';
import { postTo } from '../bot/discord.js';
import { eventButtons } from '../bot/commands/event.js';
import { brandEmbed } from '../bot/ui/embeds.js';
import { closeDuePolls } from '../bot/views/mvpView.js';
import { deleteTournamentFiles } from '../bot/tournamentSync.js';

/** Data retention (documented in the privacy policy). */
export const RETENTION = {
  /** Guild data is deleted this long after the bot is removed from the server. */
  leftGuildDays: 30,
  /** Administration log entries older than this are deleted. */
  auditDays: 365,
};

export async function sendDueReminders(context: AppContext, now = new Date()): Promise<number> {
  let sent = 0;
  for (const event of await dueReminders(context.db, now)) {
    if (!(await claimReminder(context.db, event.id, now))) continue;
    const guild = await getGuild(context.db, event.guildId);
    if (!guild || guild.leftAt) continue;
    const users = await listRegistrations(context.db, event.id);
    const mentions = users.slice(0, 80);
    const channelId = event.channelId ?? guild.eventChannelId ?? guild.announceChannelId;
    await postTo(context, event.guildId, channelId, {
      content: mentions.length ? `⏰ ${mentions.map((userId) => `<@${userId}>`).join(' ')}` : undefined,
      embeds: [brandEmbed(EMBED_COLORS.warning).setTitle(`⏰ Rappel : ${event.name}`).setDescription(`Début ${discordTime(event.startsAt, 'R')} (${discordTime(event.startsAt, 'F')}).${users.length > mentions.length ? `\n+${users.length - mentions.length} autres inscrits.` : ''}`)],
      components: [eventButtons(event)],
      allowedMentions: { users: mentions },
    });
    sent++;
  }
  return sent;
}

export async function runRetention(context: AppContext, now = new Date()): Promise<void> {
  const guilds = await purgeLeftGuilds(context.db, new Date(now.getTime() - RETENTION.leftGuildDays * 86_400_000));
  const logs = await purgeAuditOlderThan(context.db, new Date(now.getTime() - RETENTION.auditDays * 86_400_000));
  for (const guildId of guilds) await deleteTournamentFiles(context, guildId);
  if (guilds.length || logs) context.logger.info({ guilds: guilds.length, logs }, 'retention purge');
}

/** Periodic jobs. Every job is idempotent and safe to run on several instances. */
export function startScheduler(context: AppContext): () => void {
  const safe = (name: string, job: () => Promise<unknown>) => () => {
    job().catch((error) => context.logger.error({ err: error, job: name }, 'scheduled job failed'));
  };
  const reminders = setInterval(safe('reminders', () => sendDueReminders(context)), 60_000);
  const polls = setInterval(safe('mvp-polls', () => closeDuePolls(context)), 60_000);
  const retention = setInterval(safe('retention', () => runRetention(context)), 6 * 3_600_000);
  setTimeout(safe('retention', () => runRetention(context)), 30_000).unref();
  return () => {
    clearInterval(reminders);
    clearInterval(polls);
    clearInterval(retention);
  };
}
