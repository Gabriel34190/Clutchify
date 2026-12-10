import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import { ConflictError, PermissionError, UserError } from '../src/lib/errors.js';
import { listAwards } from '../src/services/awards.js';
import {
  cancelEvent,
  claimReminder,
  completeEvent,
  createEvent,
  dueReminders,
  registerForEvent,
  unregisterFromEvent,
} from '../src/services/events.js';
import { ensureGuild } from '../src/services/guilds.js';
import { getPlayerByUser, registerPlayer } from '../src/services/players.js';
import { deleteUserData, exportUserData } from '../src/services/privacy.js';
import { getRoster } from '../src/services/teams.js';
import { createTestDb } from './helpers/db.js';
import { actor, GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

describe('events', () => {
  it('only organizers create events, in the future', async () => {
    await expect(createEvent(testDb.db, actor('1'), { type: 'scrim', name: 'Scrim', startsAt: inMinutes(60) })).rejects.toBeInstanceOf(PermissionError);
    await expect(createEvent(testDb.db, organizer, { type: 'scrim', name: 'Scrim', startsAt: inMinutes(-5) })).rejects.toBeInstanceOf(UserError);
  });

  it('enforces capacity and blocks double registration', async () => {
    const event = await createEvent(testDb.db, organizer, { type: 'community', name: 'Session', startsAt: inMinutes(120), capacity: 2 });
    await registerForEvent(testDb.db, actor('400000000000000001'), event.id);
    await expect(registerForEvent(testDb.db, actor('400000000000000001'), event.id)).rejects.toBeInstanceOf(ConflictError);
    await registerForEvent(testDb.db, actor('400000000000000002'), event.id);
    await expect(registerForEvent(testDb.db, actor('400000000000000003'), event.id)).rejects.toThrow(/plus de place/);
    await unregisterFromEvent(testDb.db, actor('400000000000000002'), event.id);
    const registration = await registerForEvent(testDb.db, actor('400000000000000003'), event.id);
    expect(registration.count).toBe(2);
  });

  it('handles concurrent registrations without exceeding capacity', async () => {
    const event = await createEvent(testDb.db, organizer, { type: 'special', name: 'Rush', startsAt: inMinutes(120), capacity: 3 });
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => registerForEvent(testDb.db, actor(`41000000000000000${index}`), event.id)));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
  });

  it('cancellation returns participants; reminders are claimed once', async () => {
    const event = await createEvent(testDb.db, organizer, { type: 'friendly', name: 'Friendly', startsAt: inMinutes(30), reminderMinutes: 60 });
    const due = await dueReminders(testDb.db);
    expect(due.map((dueEvent) => dueEvent.id)).toContain(event.id);
    expect(await claimReminder(testDb.db, event.id)).toBe(true);
    expect(await claimReminder(testDb.db, event.id)).toBe(false);
    await registerForEvent(testDb.db, actor('420000000000000001'), event.id);
    const cancelled = await cancelEvent(testDb.db, organizer, event.id);
    expect(cancelled.participants).toEqual(['420000000000000001']);
    await expect(registerForEvent(testDb.db, actor('420000000000000002'), event.id)).rejects.toThrow(/annulé/);
  });

  it('completion grants participation badges to registered players', async () => {
    const event = await createEvent(testDb.db, organizer, { type: 'community', name: 'Past', startsAt: inMinutes(1) });
    await registerPlayer(testDb.db, actor('430000000000000001'), { competitiveName: 'Attendee' });
    await registerForEvent(testDb.db, actor('430000000000000001'), event.id);
    await registerForEvent(testDb.db, actor('430000000000000002'), event.id); // no profile
    await expect(completeEvent(testDb.db, organizer, event.id)).rejects.toThrow(/après son début/);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Simulate the event having started.
    const { events } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await testDb.db.update(events).set({ startsAt: inMinutes(-10) }).where(eq(events.id, event.id));
    const result = await completeEvent(testDb.db, organizer, event.id);
    expect(result.awarded).toBe(1);
    const player = await getPlayerByUser(testDb.db, GUILD, '430000000000000001');
    expect((await listAwards(testDb.db, GUILD, { playerId: player!.id })).map((award) => award.code)).toContain('EVENT_PARTICIPANT');
  });
});

describe('privacy (GDPR)', () => {
  it('exports then erases a user’s personal data', async () => {
    const { team, players } = await makeTeam(testDb.db, 'Privacy', 1);
    const userId = players[1]!;
    const exported = await exportUserData(testDb.db, userId, GUILD);
    expect(exported.playerProfiles).toHaveLength(1);
    expect(exported.teamMemberships).toHaveLength(1);
    const result = await deleteUserData(testDb.db, userId, GUILD);
    expect(result.profiles).toBe(1);
    expect(await getPlayerByUser(testDb.db, GUILD, userId)).toBeUndefined();
    expect((await getRoster(testDb.db, team.id)).map((registration) => registration.player.userId)).not.toContain(userId);
    const after = await exportUserData(testDb.db, userId, GUILD);
    expect(after.playerProfiles).toHaveLength(0);
    expect(after.actionsPerformed).toHaveLength(0);
  });
});
