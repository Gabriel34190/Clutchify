import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import { awards, matchParticipants, matches, type Award } from '../db/schema.js';
import { NotFoundError, UserError } from '../lib/errors.js';
import { optionalText } from '../lib/validation.js';
import { achievement, STREAK_THRESHOLDS } from './achievementCatalog.js';
import { audit } from './audit.js';
import { assertLevel, Level, type Actor } from './permissions.js';
import { requirePlayerByUser } from './players.js';
import { requireTeam } from './teams.js';

export interface GrantInput {
  guildId: string;
  code: string;
  playerId?: string | null;
  teamId?: string | null;
  tournamentId?: string | null;
  matchId?: string | null;
  eventId?: string | null;
  note?: string | null;
  awardedBy?: string | null;
  dedupeKey?: string | null;
}

/** Inserts an award; returns null when an identical automatic award already exists. */
export async function grantAward(db: DbOrTransaction, input: GrantInput): Promise<Award | null> {
  const [row] = await db
    .insert(awards)
    .values({
      guildId: input.guildId,
      code: input.code,
      playerId: input.playerId ?? null,
      teamId: input.teamId ?? null,
      tournamentId: input.tournamentId ?? null,
      matchId: input.matchId ?? null,
      eventId: input.eventId ?? null,
      note: input.note ?? null,
      awardedBy: input.awardedBy ?? null,
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

/** Current consecutive-win streak of a player, from recorded lineups (newest first). */
export async function currentStreak(db: DbOrTransaction, guildId: string, playerId: string): Promise<number> {
  const rows = await db
    .select({ won: matchParticipants.won })
    .from(matchParticipants)
    .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
    .where(and(eq(matchParticipants.guildId, guildId), eq(matchParticipants.playerId, playerId)))
    .orderBy(desc(matches.completedAt), desc(matches.number))
    .limit(STREAK_THRESHOLDS[STREAK_THRESHOLDS.length - 1]![0]);
  let streak = 0;
  for (const row of rows) {
    if (!row.won) break;
    streak++;
  }
  return streak;
}

/** Automatic player achievements triggered by a validated match. */
export async function evaluateMatchAwards(db: DbOrTransaction, guildId: string, matchId: string): Promise<Award[]> {
  const granted: Award[] = [];
  const winners = await db
    .select({ playerId: matchParticipants.playerId })
    .from(matchParticipants)
    .where(and(eq(matchParticipants.matchId, matchId), eq(matchParticipants.won, true)));
  for (const { playerId } of winners) {
    const first = await grantAward(db, { guildId, code: 'FIRST_WIN', playerId, matchId, dedupeKey: `FIRST_WIN:${playerId}` });
    if (first) granted.push(first);
    const streak = await currentStreak(db, guildId, playerId);
    for (const [threshold, code] of STREAK_THRESHOLDS) {
      if (streak >= threshold) {
        const award = await grantAward(db, { guildId, code, playerId, matchId, dedupeKey: `${code}:${playerId}` });
        if (award) granted.push(award);
      }
    }
  }
  return granted;
}

/** Removes automatic awards triggered by a match (used when a result is corrected). */
export async function revokeMatchAwards(db: DbOrTransaction, guildId: string, matchId: string): Promise<void> {
  await db.delete(awards).where(and(eq(awards.guildId, guildId), eq(awards.matchId, matchId), isNotNull(awards.dedupeKey)));
}

/** Organizer-granted distinction (MVP, best player, best captain, feat…). */
export async function giveManualAward(
  db: DbOrTransaction,
  actor: Actor,
  input: { code: string; userId?: string; teamId?: string; note?: string | null; tournamentId?: string | null },
): Promise<Award> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent décerner des récompenses.');
  const definition = achievement(input.code);
  if (!definition.manual && input.code !== 'TOURNAMENT_MVP') throw new UserError('Cette récompense est attribuée automatiquement à partir des résultats.');
  if (!input.userId && !input.teamId) throw new UserError('Choisis un joueur ou une équipe.');
  if (input.userId && definition.target === 'team') throw new UserError('Cette récompense est réservée aux équipes.');
  if (input.teamId && definition.target === 'player') throw new UserError('Cette récompense est réservée aux joueurs.');
  const player = input.userId ? await requirePlayerByUser(db, actor.guildId, input.userId) : undefined;
  const team = input.teamId ? await requireTeam(db, actor.guildId, input.teamId) : undefined;
  const award = await grantAward(db, {
    guildId: actor.guildId,
    code: definition.code,
    playerId: player?.id,
    teamId: team?.id,
    tournamentId: input.tournamentId ?? null,
    note: optionalText(input.note, 'Note', 200),
    awardedBy: actor.userId,
    dedupeKey: input.code === 'TOURNAMENT_MVP' && input.tournamentId ? `TOURNAMENT_MVP:${input.tournamentId}` : null,
  });
  if (!award) throw new UserError('Un MVP a déjà été désigné pour ce tournoi.');
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'award.give', targetType: player ? 'player' : 'team', targetId: (player?.id ?? team?.id)!, data: { code: definition.code } });
  return award;
}

export async function revokeAward(db: DbOrTransaction, actor: Actor, awardId: number): Promise<Award> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent retirer des récompenses.');
  const [row] = await db.delete(awards).where(and(eq(awards.guildId, actor.guildId), eq(awards.id, awardId))).returning();
  if (!row) throw new NotFoundError('Récompense introuvable.');
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'award.revoke', targetType: 'award', targetId: String(awardId), data: { code: row.code } });
  return row;
}

export async function listAwards(db: DbOrTransaction, guildId: string, target: { playerId?: string; teamId?: string }): Promise<Award[]> {
  const targetCondition = target.playerId ? eq(awards.playerId, target.playerId) : target.teamId ? eq(awards.teamId, target.teamId) : sql`false`;
  return db.select().from(awards).where(and(eq(awards.guildId, guildId), targetCondition)).orderBy(desc(awards.createdAt));
}

export async function countAwards(db: DbOrTransaction, guildId: string, target: { playerId?: string; teamId?: string }, codes: string[]): Promise<number> {
  const targetCondition = target.playerId ? eq(awards.playerId, target.playerId) : target.teamId ? eq(awards.teamId, target.teamId) : sql`false`;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(awards)
    .where(and(eq(awards.guildId, guildId), targetCondition, inArray(awards.code, codes)));
  return row?.count ?? 0;
}
