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

let h: DbHandle;
beforeAll(async () => {
  h = await createTestDb();
  await ensureGuild(h.db, GUILD);
});
afterAll(() => h.close());

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

describe('events', () => {
  it('only organizers create events, in the future', async () => {
    await expect(createEvent(h.db, actor('1'), { type: 'scrim', name: 'Scrim', startsAt: inMinutes(60) })).rejects.toBeInstanceOf(PermissionError);
    await expect(createEvent(h.db, organizer, { type: 'scrim', name: 'Scrim', startsAt: inMinutes(-5) })).rejects.toBeInstanceOf(UserError);
  });

  it('enforces capacity and blocks double registration', async () => {
    const ev = await createEvent(h.db, organizer, { type: 'community', name: 'Session', startsAt: inMinutes(120), capacity: 2 });
    await registerForEvent(h.db, actor('400000000000000001'), ev.id);
    await expect(registerForEvent(h.db, actor('400000000000000001'), ev.id)).rejects.toBeInstanceOf(ConflictError);
    await registerForEvent(h.db, actor('400000000000000002'), ev.id);
    await expect(registerForEvent(h.db, actor('400000000000000003'), ev.id)).rejects.toThrow(/plus de place/);
    await unregisterFromEvent(h.db, actor('400000000000000002'), ev.id);
    const r = await registerForEvent(h.db, actor('400000000000000003'), ev.id);
    expect(r.count).toBe(2);
  });

  it('handles concurrent registrations without exceeding capacity', async () => {
    const ev = await createEvent(h.db, organizer, { type: 'special', name: 'Rush', startsAt: inMinutes(120), capacity: 3 });
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => registerForEvent(h.db, actor(`41000000000000000${i}`), ev.id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
  });

  it('cancellation returns participants; reminders are claimed once', async () => {
    const ev = await createEvent(h.db, organizer, { type: 'friendly', name: 'Friendly', startsAt: inMinutes(30), reminderMinutes: 60 });
    const due = await dueReminders(h.db);
    expect(due.map((e) => e.id)).toContain(ev.id);
    expect(await claimReminder(h.db, ev.id)).toBe(true);
    expect(await claimReminder(h.db, ev.id)).toBe(false);
    await registerForEvent(h.db, actor('420000000000000001'), ev.id);
    const c = await cancelEvent(h.db, organizer, ev.id);
    expect(c.participants).toEqual(['420000000000000001']);
    await expect(registerForEvent(h.db, actor('420000000000000002'), ev.id)).rejects.toThrow(/annulé/);
  });

  it('completion grants participation badges to registered players', async () => {
    const ev = await createEvent(h.db, organizer, { type: 'community', name: 'Past', startsAt: inMinutes(1) });
    await registerPlayer(h.db, actor('430000000000000001'), { competitiveName: 'Attendee' });
    await registerForEvent(h.db, actor('430000000000000001'), ev.id);
    await registerForEvent(h.db, actor('430000000000000002'), ev.id); // no profile
    await expect(completeEvent(h.db, organizer, ev.id)).rejects.toThrow(/après son début/);
    await new Promise((r) => setTimeout(r, 0));
    // Simulate the event having started.
    const { events } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await h.db.update(events).set({ startsAt: inMinutes(-10) }).where(eq(events.id, ev.id));
    const res = await completeEvent(h.db, organizer, ev.id);
    expect(res.awarded).toBe(1);
    const p = await getPlayerByUser(h.db, GUILD, '430000000000000001');
    expect((await listAwards(h.db, GUILD, { playerId: p!.id })).map((a) => a.code)).toContain('EVENT_PARTICIPANT');
  });
});

describe('privacy (GDPR)', () => {
  it('exports then erases a user’s personal data', async () => {
    const { team, players } = await makeTeam(h.db, 'Privacy', 1);
    const uid = players[1]!;
    const exported = await exportUserData(h.db, uid, GUILD);
    expect(exported.playerProfiles).toHaveLength(1);
    expect(exported.teamMemberships).toHaveLength(1);
    const res = await deleteUserData(h.db, uid, GUILD);
    expect(res.profiles).toBe(1);
    expect(await getPlayerByUser(h.db, GUILD, uid)).toBeUndefined();
    expect((await getRoster(h.db, team.id)).map((r) => r.player.userId)).not.toContain(uid);
    const after = await exportUserData(h.db, uid, GUILD);
    expect(after.playerProfiles).toHaveLength(0);
    expect(after.actionsPerformed).toHaveLength(0);
  });
});
