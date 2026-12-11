import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/bot/context.js';
import type { DbHandle } from '../src/db/client.js';
import { guilds } from '../src/db/schema.js';
import { logger } from '../src/lib/logger.js';
import { createEvent, registerForEvent, setEventDiscordRefs } from '../src/services/events.js';
import { ensureGuild, getGuild, markGuildLeft } from '../src/services/guilds.js';
import { runRetention, sendDueReminders } from '../src/scheduler/index.js';
import { createTestDb } from './helpers/db.js';
import { actor, GUILD, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
const sent: { content?: string; allowedMentions?: { users?: string[] } }[] = [];

/** Minimal stand-in for the discord.js client: one text channel that records messages. */
function fakeCtx(): AppContext {
  const channel = {
    isTextBased: () => true,
    isDMBased: () => false,
    guildId: GUILD,
    guild: { members: { me: null } },
    send: async (message: (typeof sent)[number]) => {
      sent.push(message);
      return { id: 'm1' };
    },
  };
  return { db: testDb.db, logger, config: {} as AppContext['config'], client: { channels: { fetch: async () => channel } } as unknown as AppContext['client'] };
}

beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

describe('scheduler', () => {
  it('sends each due reminder exactly once, mentioning registrants', async () => {
    const event = await createEvent(testDb.db, organizer, { type: 'scrim', name: 'Night Scrim', startsAt: new Date(Date.now() + 30 * 60_000), reminderMinutes: 60 });
    await setEventDiscordRefs(testDb.db, event.id, { channelId: '555555555555555555' });
    await registerForEvent(testDb.db, actor('600000000000000001'), event.id);
    const context = fakeCtx();
    expect(await sendDueReminders(context)).toBe(1);
    expect(await sendDueReminders(context)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.content).toContain('<@600000000000000001>');
    expect(sent[0]!.allowedMentions?.users).toEqual(['600000000000000001']);
  });

  it('purges guilds removed for more than 30 days', async () => {
    const other = '100000000000000555';
    await ensureGuild(testDb.db, other);
    await markGuildLeft(testDb.db, other);
    await testDb.db.update(guilds).set({ leftAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(guilds.id, other));
    await runRetention(fakeCtx());
    expect(await getGuild(testDb.db, other)).toBeUndefined();
    expect(await getGuild(testDb.db, GUILD)).toBeDefined();
  });
});
