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

let h: DbHandle;
const sent: { content?: string; allowedMentions?: { users?: string[] } }[] = [];

/** Minimal stand-in for the discord.js client: one text channel that records messages. */
function fakeCtx(): AppContext {
  const channel = {
    isTextBased: () => true,
    isDMBased: () => false,
    guildId: GUILD,
    guild: { members: { me: null } },
    send: async (msg: (typeof sent)[number]) => {
      sent.push(msg);
      return { id: 'm1' };
    },
  };
  return { db: h.db, logger, config: {} as AppContext['config'], client: { channels: { fetch: async () => channel } } as unknown as AppContext['client'] };
}

beforeAll(async () => {
  h = await createTestDb();
  await ensureGuild(h.db, GUILD);
});
afterAll(() => h.close());

describe('scheduler', () => {
  it('sends each due reminder exactly once, mentioning registrants', async () => {
    const ev = await createEvent(h.db, organizer, { type: 'scrim', name: 'Night Scrim', startsAt: new Date(Date.now() + 30 * 60_000), reminderMinutes: 60 });
    await setEventDiscordRefs(h.db, ev.id, { channelId: '555555555555555555' });
    await registerForEvent(h.db, actor('600000000000000001'), ev.id);
    const ctx = fakeCtx();
    expect(await sendDueReminders(ctx)).toBe(1);
    expect(await sendDueReminders(ctx)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.content).toContain('<@600000000000000001>');
    expect(sent[0]!.allowedMentions?.users).toEqual(['600000000000000001']);
  });

  it('purges guilds removed for more than 30 days', async () => {
    const other = '100000000000000555';
    await ensureGuild(h.db, other);
    await markGuildLeft(h.db, other);
    await h.db.update(guilds).set({ leftAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(guilds.id, other));
    await runRetention(fakeCtx());
    expect(await getGuild(h.db, other)).toBeUndefined();
    expect(await getGuild(h.db, GUILD)).toBeDefined();
  });
});
