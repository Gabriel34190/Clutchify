import { eq } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import {
  auditLogs,
  awards,
  eventRegistrations,
  events,
  guilds,
  matches,
  matchParticipants,
  media,
  mvpPolls,
  mvpVotes,
  players,
  teamMembers,
  teams,
  tournamentEntries,
  tournaments,
  transfers,
} from '../db/schema.js';

export const GUILD_EXPORT_VERSION = 1;

/**
 * Every row of a server, as plain JSON, for reading or archiving outside the bot.
 * Images are listed without their bytes (kind and size only) to keep the file small.
 */
export async function exportGuildData(db: DbOrTransaction, guildId: string) {
  const [guild] = await db.select().from(guilds).where(eq(guilds.id, guildId));
  const images = await db
    .select({ id: media.id, kind: media.kind, mime: media.mime, width: media.width, height: media.height, createdAt: media.createdAt, data: media.data })
    .from(media)
    .where(eq(media.guildId, guildId));
  return {
    format: 'clutchify-guild-export',
    version: GUILD_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    guild: guild ?? null,
    players: await db.select().from(players).where(eq(players.guildId, guildId)),
    teams: await db.select().from(teams).where(eq(teams.guildId, guildId)),
    teamMembers: await db.select().from(teamMembers).where(eq(teamMembers.guildId, guildId)),
    transfers: await db.select().from(transfers).where(eq(transfers.guildId, guildId)),
    tournaments: await db.select().from(tournaments).where(eq(tournaments.guildId, guildId)),
    tournamentEntries: await db.select().from(tournamentEntries).where(eq(tournamentEntries.guildId, guildId)),
    matches: await db.select().from(matches).where(eq(matches.guildId, guildId)),
    matchParticipants: await db.select().from(matchParticipants).where(eq(matchParticipants.guildId, guildId)),
    events: await db.select().from(events).where(eq(events.guildId, guildId)),
    eventRegistrations: await db.select().from(eventRegistrations).where(eq(eventRegistrations.guildId, guildId)),
    awards: await db.select().from(awards).where(eq(awards.guildId, guildId)),
    media: images.map(({ data, ...rest }) => ({ ...rest, bytes: data.length })),
    mvpPolls: await db.select().from(mvpPolls).where(eq(mvpPolls.guildId, guildId)),
    mvpVotes: await db.select().from(mvpVotes).where(eq(mvpVotes.guildId, guildId)),
    auditLogs: await db.select().from(auditLogs).where(eq(auditLogs.guildId, guildId)),
  };
}
