import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { auditLogs, awards, eventRegistrations, matchParticipants, media, mvpVotes, players, teamMembers, transfers } from '../db/schema.js';

/**
 * GDPR tooling: right of access (export) and right to erasure (delete).
 * Scope is one guild, or every guild where the user has data.
 */
export async function exportUserData(db: DbOrTx, userId: string, guildId?: string) {
  const playerRows = await db
    .select()
    .from(players)
    .where(guildId ? and(eq(players.userId, userId), eq(players.guildId, guildId)) : eq(players.userId, userId));
  const playerIds = playerRows.map((p) => p.id);
  const inPlayers = <T>(fn: () => Promise<T[]>) => (playerIds.length ? fn() : Promise.resolve([] as T[]));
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
    playerProfiles: playerRows.map(({ avatarMediaId, ...p }) => ({ ...p, hasCustomPhoto: !!avatarMediaId })),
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
export async function deleteUserData(db: DbOrTx, userId: string, guildId?: string): Promise<{ profiles: number; registrations: number }> {
  return db.transaction(async (tx) => {
    const scopePlayers = guildId ? and(eq(players.userId, userId), eq(players.guildId, guildId)) : eq(players.userId, userId);
    const ps = await tx.select({ id: players.id, avatar: players.avatarMediaId, guildId: players.guildId }).from(players).where(scopePlayers);
    const deleted = await tx.delete(players).where(scopePlayers).returning({ id: players.id });
    if (ps.some((p) => p.avatar)) {
      await tx.delete(media).where(inArray(media.id, ps.map((p) => p.avatar).filter((x): x is string => !!x)));
    }
    const regs = await tx
      .delete(eventRegistrations)
      .where(guildId ? and(eq(eventRegistrations.userId, userId), eq(eventRegistrations.guildId, guildId)) : eq(eventRegistrations.userId, userId))
      .returning({ id: eventRegistrations.id });
    await tx.delete(mvpVotes).where(guildId ? and(eq(mvpVotes.voterId, userId), eq(mvpVotes.guildId, guildId)) : eq(mvpVotes.voterId, userId));
    await tx
      .update(auditLogs)
      .set({ actorId: null })
      .where(guildId ? and(eq(auditLogs.actorId, userId), eq(auditLogs.guildId, guildId)) : eq(auditLogs.actorId, userId));
    // Clear audit payloads that mention the user (Discord ids are digits only).
    if (/^\d{5,25}$/.test(userId)) {
      await tx
        .update(auditLogs)
        .set({ data: {} })
        .where(and(guildId ? eq(auditLogs.guildId, guildId) : undefined, sql`${auditLogs.data}::text like ${`%"${userId}"%`}`));
    }
    return { profiles: deleted.length, registrations: regs.length };
  });
}
