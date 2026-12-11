import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import { auditLogs, awards, eventRegistrations, matchParticipants, media, mvpVotes, players, teamMembers, transfers } from '../db/schema.js';

/**
 * GDPR tooling: right of access (export) and right to erasure (delete).
 * Scope is one guild, or every guild where the user has data.
 */
export async function exportUserData(db: DbOrTransaction, userId: string, guildId?: string) {
  const playerRows = await db
    .select()
    .from(players)
    .where(guildId ? and(eq(players.userId, userId), eq(players.guildId, guildId)) : eq(players.userId, userId));
  const playerIds = playerRows.map((player) => player.id);
  const inPlayers = <T>(query: () => Promise<T[]>) => (playerIds.length ? query() : Promise.resolve([] as T[]));
  const [memberships, participations, awardRows, transferRows] = await Promise.all([
    inPlayers(() => db.select().from(teamMembers).where(inArray(teamMembers.playerId, playerIds))),
    inPlayers(() => db.select().from(matchParticipants).where(inArray(matchParticipants.playerId, playerIds))),
    inPlayers(() => db.select().from(awards).where(inArray(awards.playerId, playerIds))),
    inPlayers(() => db.select().from(transfers).where(inArray(transfers.playerId, playerIds))),
  ]);
  const registrations = await db
    .select()
    .from(eventRegistrations)
    .where(guildId ? and(eq(eventRegistrations.userId, userId), eq(eventRegistrations.guildId, guildId)) : eq(eventRegistrations.userId, userId));
  const votes = await db
    .select({ guildId: mvpVotes.guildId, pollId: mvpVotes.pollId, playerId: mvpVotes.playerId, createdAt: mvpVotes.createdAt })
    .from(mvpVotes)
    .where(guildId ? and(eq(mvpVotes.voterId, userId), eq(mvpVotes.guildId, guildId)) : eq(mvpVotes.voterId, userId));
  const auditRows = await db
    .select({ guildId: auditLogs.guildId, action: auditLogs.action, targetType: auditLogs.targetType, targetId: auditLogs.targetId, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(guildId ? and(eq(auditLogs.actorId, userId), eq(auditLogs.guildId, guildId)) : eq(auditLogs.actorId, userId));
  return {
    exportedAt: new Date().toISOString(),
    discordUserId: userId,
    scope: guildId ? { guildId } : 'all_guilds',
    playerProfiles: playerRows.map(({ avatarMediaId, ...profile }) => ({ ...profile, hasCustomPhoto: !!avatarMediaId })),
    teamMemberships: memberships,
    matchParticipations: participations,
    awards: awardRows,
    transfers: transferRows,
    eventRegistrations: registrations,
    mvpVotes: votes,
    actionsPerformed: auditRows,
  };
}

/**
 * Erases a user's personal data: player profile (cascades to memberships, lineups,
 * awards, transfers, uploaded photo reference), event registrations; audit entries are
 * kept for server administration but de-identified (actor removed).
 * Team-level results are not personal data and stay unchanged.
 */
export async function deleteUserData(db: DbOrTransaction, userId: string, guildId?: string): Promise<{ profiles: number; registrations: number }> {
  return db.transaction(async (transaction) => {
    const scopePlayers = guildId ? and(eq(players.userId, userId), eq(players.guildId, guildId)) : eq(players.userId, userId);
    const scopedPlayers = await transaction.select({ id: players.id, avatar: players.avatarMediaId, guildId: players.guildId }).from(players).where(scopePlayers);
    const deleted = await transaction.delete(players).where(scopePlayers).returning({ id: players.id });
    if (scopedPlayers.some((player) => player.avatar)) {
      await transaction.delete(media).where(inArray(media.id, scopedPlayers.map((player) => player.avatar).filter((avatarId): avatarId is string => !!avatarId)));
    }
    const registrations = await transaction
      .delete(eventRegistrations)
      .where(guildId ? and(eq(eventRegistrations.userId, userId), eq(eventRegistrations.guildId, guildId)) : eq(eventRegistrations.userId, userId))
      .returning({ id: eventRegistrations.id });
    await transaction.delete(mvpVotes).where(guildId ? and(eq(mvpVotes.voterId, userId), eq(mvpVotes.guildId, guildId)) : eq(mvpVotes.voterId, userId));
    await transaction
      .update(auditLogs)
      .set({ actorId: null })
      .where(guildId ? and(eq(auditLogs.actorId, userId), eq(auditLogs.guildId, guildId)) : eq(auditLogs.actorId, userId));
    // Clear audit payloads that mention the user (Discord ids are digits only).
    if (/^\d{5,25}$/.test(userId)) {
      await transaction
        .update(auditLogs)
        .set({ data: {} })
        .where(and(guildId ? eq(auditLogs.guildId, guildId) : undefined, sql`${auditLogs.data}::text like ${`%"${userId}"%`}`));
    }
    return { profiles: deleted.length, registrations: registrations.length };
  });
}
