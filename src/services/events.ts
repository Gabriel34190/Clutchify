import { and, asc, eq, gt, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import { eventRegistrations, events, players, type EventType, type GuildEvent } from '../db/schema.js';
import { ConflictError, isUniqueViolation, NotFoundError, UserError } from '../lib/errors.js';
import { intInRange, optionalText, requireText } from '../lib/validation.js';
import { audit } from './audit.js';
import { grantAward } from './awards.js';
import { assertLevel, Level, type Actor } from './permissions.js';

export const EVENT_TYPE_LABELS: Record<EventType, string> = {
  tournament: '🏆 Tournoi',
  scrim: '⚔️ Scrim',
  friendly: '🤝 Match amical',
  recruitment: '📋 Recrutement',
  community: '🎮 Session communautaire',
  special: '✨ Compétition spéciale',
};

export interface EventInput {
  type: EventType;
  name: string;
  description?: string | null;
  startsAt: Date;
  durationMinutes?: number;
  capacity?: number | null;
  reminderMinutes?: number;
  imageMediaId?: string | null;
  tournamentId?: string | null;
}

export async function createEvent(db: DbOrTransaction, actor: Actor, input: EventInput, now = new Date()): Promise<GuildEvent> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent créer des événements.');
  if (input.startsAt.getTime() <= now.getTime()) throw new UserError('La date de début doit être dans le futur.');
  if (input.startsAt.getTime() > now.getTime() + 366 * 86_400_000) throw new UserError('La date de début doit être dans les 12 prochains mois.');
  const duration = intInRange(input.durationMinutes ?? 120, 'Durée (minutes)', 15, 60 * 24 * 7);
  const [row] = await db
    .insert(events)
    .values({
      guildId: actor.guildId,
      type: input.type,
      name: requireText(input.name, 'Nom de l’événement', { min: 3, max: 80 }),
      description: optionalText(input.description, 'Description', 1000),
      startsAt: input.startsAt,
      endsAt: new Date(input.startsAt.getTime() + duration * 60_000),
      capacity: input.capacity ? intInRange(input.capacity, 'Nombre de places', 1, 10_000) : null,
      reminderMinutes: intInRange(input.reminderMinutes ?? 60, 'Rappel (minutes avant)', 0, 60 * 24 * 7),
      imageMediaId: input.imageMediaId ?? null,
      tournamentId: input.tournamentId ?? null,
      createdBy: actor.userId,
    })
    .returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'event.create', targetType: 'event', targetId: row!.id, data: { name: row!.name, type: row!.type } });
  return row!;
}

export async function getEvent(db: DbOrTransaction, guildId: string, id: string): Promise<GuildEvent> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError('Événement introuvable.');
  const [row] = await db.select().from(events).where(and(eq(events.guildId, guildId), eq(events.id, id)));
  if (!row) throw new NotFoundError('Événement introuvable.');
  return row;
}

export async function listUpcomingEvents(db: DbOrTransaction, guildId: string, now = new Date()): Promise<GuildEvent[]> {
  return db
    .select()
    .from(events)
    .where(and(eq(events.guildId, guildId), eq(events.status, 'scheduled'), gt(events.endsAt, now)))
    .orderBy(asc(events.startsAt))
    .limit(25);
}

export async function searchEvents(db: DbOrTransaction, guildId: string, query: string, now = new Date()): Promise<GuildEvent[]> {
  const pattern = `%${query.replace(/[%_\\]/g, (special) => `\\${special}`)}%`;
  return db
    .select()
    .from(events)
    .where(and(eq(events.guildId, guildId), sql`${events.name} ilike ${pattern}`, gte(events.endsAt, new Date(now.getTime() - 7 * 86_400_000))))
    .orderBy(asc(events.startsAt))
    .limit(25);
}

export async function registrationCount(db: DbOrTransaction, eventId: string): Promise<number> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(eventRegistrations).where(eq(eventRegistrations.eventId, eventId));
  return row?.count ?? 0;
}

export async function listRegistrations(db: DbOrTransaction, eventId: string): Promise<string[]> {
  const rows = await db.select({ userId: eventRegistrations.userId }).from(eventRegistrations).where(eq(eventRegistrations.eventId, eventId)).orderBy(asc(eventRegistrations.createdAt));
  return rows.map((row) => row.userId);
}

/** Registers a member. Capacity is checked under a row lock; duplicates hit a unique index. */
export async function registerForEvent(db: DbOrTransaction, actor: Actor, eventId: string, now = new Date()): Promise<{ event: GuildEvent; count: number }> {
  return db.transaction(async (transaction) => {
    const [event] = await transaction.select().from(events).where(and(eq(events.guildId, actor.guildId), eq(events.id, eventId))).for('update');
    if (!event) throw new NotFoundError('Événement introuvable.');
    if (event.status !== 'scheduled') throw new UserError(event.status === 'cancelled' ? 'Cet événement a été annulé.' : 'Cet événement est terminé.');
    if (event.startsAt.getTime() <= now.getTime()) throw new UserError('Cet événement a déjà commencé : les inscriptions sont closes.');
    const count = await registrationCount(transaction, event.id);
    if (event.capacity !== null && count >= event.capacity) throw new ConflictError('Il n’y a plus de place pour cet événement.');
    try {
      await transaction.insert(eventRegistrations).values({ guildId: actor.guildId, eventId: event.id, userId: actor.userId });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError('Tu es déjà inscrit(e) à cet événement.');
      throw error;
    }
    return { event, count: count + 1 };
  });
}

export async function unregisterFromEvent(db: DbOrTransaction, actor: Actor, eventId: string): Promise<{ event: GuildEvent; count: number }> {
  const event = await getEvent(db, actor.guildId, eventId);
  if (event.status !== 'scheduled') throw new UserError('Cet événement n’est plus ouvert.');
  const deleted = await db
    .delete(eventRegistrations)
    .where(and(eq(eventRegistrations.eventId, event.id), eq(eventRegistrations.userId, actor.userId)))
    .returning({ id: eventRegistrations.id });
  if (deleted.length === 0) throw new NotFoundError('Tu n’es pas inscrit(e) à cet événement.');
  return { event, count: await registrationCount(db, event.id) };
}

export async function cancelEvent(db: DbOrTransaction, actor: Actor, eventId: string): Promise<{ event: GuildEvent; participants: string[] }> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent annuler un événement.');
  const event = await getEvent(db, actor.guildId, eventId);
  if (event.status !== 'scheduled') throw new ConflictError('Cet événement est déjà annulé ou terminé.');
  const [row] = await db.update(events).set({ status: 'cancelled' }).where(eq(events.id, event.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'event.cancel', targetType: 'event', targetId: event.id });
  return { event: row!, participants: await listRegistrations(db, event.id) };
}

/** Closes an event; registered members with a player profile receive the participation badge. */
export async function completeEvent(db: DbOrTransaction, actor: Actor, eventId: string): Promise<{ event: GuildEvent; awarded: number }> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent clôturer un événement.');
  return db.transaction(async (transaction) => {
    const [event] = await transaction.select().from(events).where(and(eq(events.guildId, actor.guildId), eq(events.id, eventId))).for('update');
    if (!event) throw new NotFoundError('Événement introuvable.');
    if (event.status !== 'scheduled') throw new ConflictError('Cet événement est déjà annulé ou terminé.');
    if (event.startsAt.getTime() > Date.now()) throw new UserError('Un événement ne peut être clôturé qu’après son début.');
    const userIds = await listRegistrations(transaction, event.id);
    let awarded = 0;
    if (userIds.length) {
      const registeredPlayers = await transaction.select().from(players).where(and(eq(players.guildId, actor.guildId), inArray(players.userId, userIds)));
      for (const player of registeredPlayers) {
        const award = await grantAward(transaction, { guildId: actor.guildId, code: 'EVENT_PARTICIPANT', playerId: player.id, eventId: event.id, dedupeKey: `EVENT:${event.id}:${player.id}` });
        if (award) awarded++;
      }
    }
    const [row] = await transaction.update(events).set({ status: 'completed' }).where(eq(events.id, event.id)).returning();
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'event.complete', targetType: 'event', targetId: event.id, data: { awarded } });
    return { event: row!, awarded };
  });
}

export async function setEventDiscordRefs(db: DbOrTransaction, eventId: string, references: { channelId?: string | null; messageId?: string | null; discordEventId?: string | null }) {
  await db.update(events).set(references).where(eq(events.id, eventId));
}

/** Events whose reminder time has come and that have not been reminded yet (all guilds). */
export async function dueReminders(db: DbOrTransaction, now = new Date()): Promise<GuildEvent[]> {
  return db
    .select()
    .from(events)
    .where(
      and(
        eq(events.status, 'scheduled'),
        isNull(events.reminderSentAt),
        gt(events.reminderMinutes, 0),
        gt(events.startsAt, now),
        lte(sql`${events.startsAt} - make_interval(mins => ${events.reminderMinutes})`, now),
      ),
    )
    .limit(50);
}

/** Atomically claims a reminder so it is never sent twice (even with several workers). */
export async function claimReminder(db: DbOrTransaction, eventId: string, now = new Date()): Promise<boolean> {
  const claimed = await db
    .update(events)
    .set({ reminderSentAt: now })
    .where(and(eq(events.id, eventId), isNull(events.reminderSentAt)))
    .returning({ id: events.id });
  return claimed.length > 0;
}
