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

export async function sendDueReminders(ctx: AppContext, now = new Date()): Promise<number> {
  let sent = 0;
  for (const ev of await dueReminders(ctx.db, now)) {
    if (!(await claimReminder(ctx.db, ev.id, now))) continue;
    const g = await getGuild(ctx.db, ev.guildId);
    if (!g || g.leftAt) continue;
    const users = await listRegistrations(ctx.db, ev.id);
    const mentions = users.slice(0, 80);
    const channelId = ev.channelId ?? g.eventChannelId ?? g.announceChannelId;
    await postTo(ctx, ev.guildId, channelId, {
      content: mentions.length ? `⏰ ${mentions.map((u) => `<@${u}>`).join(' ')}` : undefined,
      embeds: [brandEmbed(EMBED_COLORS.warning).setTitle(`⏰ Rappel : ${ev.name}`).setDescription(`Début ${discordTime(ev.startsAt, 'R')} (${discordTime(ev.startsAt, 'F')}).${users.length > mentions.length ? `\n+${users.length - mentions.length} autres inscrits.` : ''}`)],
      components: [eventButtons(ev)],
      allowedMentions: { users: mentions },
    });
    sent++;
  }
  return sent;
}

export async function runRetention(ctx: AppContext, now = new Date()): Promise<void> {
  const guilds = await purgeLeftGuilds(ctx.db, new Date(now.getTime() - RETENTION.leftGuildDays * 86_400_000));
  const logs = await purgeAuditOlderThan(ctx.db, new Date(now.getTime() - RETENTION.auditDays * 86_400_000));
  for (const id of guilds) await deleteTournamentFiles(ctx, id);
  if (guilds.length || logs) ctx.logger.info({ guilds: guilds.length, logs }, 'retention purge');
}

/** Periodic jobs. Every job is idempotent and safe to run on several instances. */
export function startScheduler(ctx: AppContext): () => void {
  const safe = (name: string, fn: () => Promise<unknown>) => () => {
    fn().catch((e) => ctx.logger.error({ err: e, job: name }, 'scheduled job failed'));
  };
  const reminders = setInterval(safe('reminders', () => sendDueReminders(ctx)), 60_000);
  const polls = setInterval(safe('mvp-polls', () => closeDuePolls(ctx)), 60_000);
  const retention = setInterval(safe('retention', () => runRetention(ctx)), 6 * 3_600_000);
  setTimeout(safe('retention', () => runRetention(ctx)), 30_000).unref();
  return () => {
    clearInterval(reminders);
    clearInterval(polls);
    clearInterval(retention);
  };
}
