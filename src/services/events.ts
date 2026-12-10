import { and, asc, eq, gt, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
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

export async function createEvent(db: DbOrTx, actor: Actor, input: EventInput, now = new Date()): Promise<GuildEvent> {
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

export async function getEvent(db: DbOrTx, guildId: string, id: string): Promise<GuildEvent> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundError('Événement introuvable.');
  const [row] = await db.select().from(events).where(and(eq(events.guildId, guildId), eq(events.id, id)));
  if (!row) throw new NotFoundError('Événement introuvable.');
  return row;
}

export async function listUpcomingEvents(db: DbOrTx, guildId: string, now = new Date()): Promise<GuildEvent[]> {
  return db
    .select()
    .from(events)
    .where(and(eq(events.guildId, guildId), eq(events.status, 'scheduled'), gt(events.endsAt, now)))
    .orderBy(asc(events.startsAt))
    .limit(25);
}

export async function searchEvents(db: DbOrTx, guildId: string, query: string, now = new Date()): Promise<GuildEvent[]> {
  const q = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return db
    .select()
    .from(events)
    .where(and(eq(events.guildId, guildId), sql`${events.name} ilike ${q}`, gte(events.endsAt, new Date(now.getTime() - 7 * 86_400_000))))
    .orderBy(asc(events.startsAt))
    .limit(25);
}

export async function registrationCount(db: DbOrTx, eventId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(eventRegistrations).where(eq(eventRegistrations.eventId, eventId));
  return r?.n ?? 0;
}

export async function listRegistrations(db: DbOrTx, eventId: string): Promise<string[]> {
  const rows = await db.select({ userId: eventRegistrations.userId }).from(eventRegistrations).where(eq(eventRegistrations.eventId, eventId)).orderBy(asc(eventRegistrations.createdAt));
  return rows.map((r) => r.userId);
}

/** Registers a member. Capacity is checked under a row lock; duplicates hit a unique index. */
export async function registerForEvent(db: DbOrTx, actor: Actor, eventId: string, now = new Date()): Promise<{ event: GuildEvent; count: number }> {
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(and(eq(events.guildId, actor.guildId), eq(events.id, eventId))).for('update');
    if (!ev) throw new NotFoundError('Événement introuvable.');
    if (ev.status !== 'scheduled') throw new UserError(ev.status === 'cancelled' ? 'Cet événement a été annulé.' : 'Cet événement est terminé.');
    if (ev.startsAt.getTime() <= now.getTime()) throw new UserError('Cet événement a déjà commencé : les inscriptions sont closes.');
    const count = await registrationCount(tx, ev.id);
    if (ev.capacity !== null && count >= ev.capacity) throw new ConflictError('Il n’y a plus de place pour cet événement.');
    try {
      await tx.insert(eventRegistrations).values({ guildId: actor.guildId, eventId: ev.id, userId: actor.userId });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError('Tu es déjà inscrit(e) à cet événement.');
      throw e;
    }
    return { event: ev, count: count + 1 };
  });
}

export async function unregisterFromEvent(db: DbOrTx, actor: Actor, eventId: string): Promise<{ event: GuildEvent; count: number }> {
  const ev = await getEvent(db, actor.guildId, eventId);
  if (ev.status !== 'scheduled') throw new UserError('Cet événement n’est plus ouvert.');
  const res = await db
    .delete(eventRegistrations)
    .where(and(eq(eventRegistrations.eventId, ev.id), eq(eventRegistrations.userId, actor.userId)))
    .returning({ id: eventRegistrations.id });
  if (res.length === 0) throw new NotFoundError('Tu n’es pas inscrit(e) à cet événement.');
  return { event: ev, count: await registrationCount(db, ev.id) };
}

export async function cancelEvent(db: DbOrTx, actor: Actor, eventId: string): Promise<{ event: GuildEvent; participants: string[] }> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent annuler un événement.');
  const ev = await getEvent(db, actor.guildId, eventId);
  if (ev.status !== 'scheduled') throw new ConflictError('Cet événement est déjà annulé ou terminé.');
  const [row] = await db.update(events).set({ status: 'cancelled' }).where(eq(events.id, ev.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'event.cancel', targetType: 'event', targetId: ev.id });
  return { event: row!, participants: await listRegistrations(db, ev.id) };
}

/** Closes an event; registered members with a player profile receive the participation badge. */
export async function completeEvent(db: DbOrTx, actor: Actor, eventId: string): Promise<{ event: GuildEvent; awarded: number }> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent clôturer un événement.');
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(and(eq(events.guildId, actor.guildId), eq(events.id, eventId))).for('update');
    if (!ev) throw new NotFoundError('Événement introuvable.');
    if (ev.status !== 'scheduled') throw new ConflictError('Cet événement est déjà annulé ou terminé.');
    if (ev.startsAt.getTime() > Date.now()) throw new UserError('Un événement ne peut être clôturé qu’après son début.');
    const userIds = await listRegistrations(tx, ev.id);
    let awarded = 0;
    if (userIds.length) {
      const ps = await tx.select().from(players).where(and(eq(players.guildId, actor.guildId), inArray(players.userId, userIds)));
      for (const p of ps) {
        const a = await grantAward(tx, { guildId: actor.guildId, code: 'EVENT_PARTICIPANT', playerId: p.id, eventId: ev.id, dedupeKey: `EVENT:${ev.id}:${p.id}` });
        if (a) awarded++;
      }
    }
    const [row] = await tx.update(events).set({ status: 'completed' }).where(eq(events.id, ev.id)).returning();
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'event.complete', targetType: 'event', targetId: ev.id, data: { awarded } });
    return { event: row!, awarded };
  });
}

export async function setEventDiscordRefs(db: DbOrTx, eventId: string, refs: { channelId?: string | null; messageId?: string | null; discordEventId?: string | null }) {
  await db.update(events).set(refs).where(eq(events.id, eventId));
}

/** Events whose reminder time has come and that have not been reminded yet (all guilds). */
export async function dueReminders(db: DbOrTx, now = new Date()): Promise<GuildEvent[]> {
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
export async function claimReminder(db: DbOrTx, eventId: string, now = new Date()): Promise<boolean> {
  const res = await db
    .update(events)
    .set({ reminderSentAt: now })
    .where(and(eq(events.id, eventId), isNull(events.reminderSentAt)))
    .returning({ id: events.id });
  return res.length > 0;
}
