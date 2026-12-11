/**
 * File: auto-start.test.ts
 * Description: Tests of the automatic tournament start once the tournament is full.
 * Responsibilities:
 * - No start while approved teams are below the maximum.
 * - Start (bracket generated) as soon as the maximum is reached, with the bot as actor.
 * - A second call on a started tournament does nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/bot/context.js';
import { autoStartIfFull } from '../src/bot/tournamentStart.js';
import type { DbHandle } from '../src/db/client.js';
import type { Guild } from '../src/db/schema.js';
import { ensureGuild } from '../src/services/guilds.js';
import { createTournament, getTournament, listMatches, registerTeam } from '../src/services/tournaments.js';
import { createTestDb } from './helpers/db.js';
import { GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
let guildSettings: Guild;
let context: AppContext;
const silentLogger = { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined };

beforeAll(async () => {
  testDb = await createTestDb();
  guildSettings = await ensureGuild(testDb.db, GUILD);
  // Minimal context: no announce channel, no info message, no tournament files directory.
  context = {
    db: testDb.db,
    client: { user: { id: '999999999999999999' }, channels: { fetch: async () => null } },
    logger: silentLogger,
    config: {},
  } as unknown as AppContext;
});
afterAll(() => testDb.close());

describe('autoStartIfFull', () => {
  it('waits for the last team, then starts the tournament', async () => {
    const tournament = await createTournament(testDb.db, organizer, { name: 'Auto Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 2 });
    const first = await makeTeam(testDb.db, 'auto-a', 1);
    await registerTeam(testDb.db, organizer, tournament.id, first.team.id);
    expect(await autoStartIfFull(context, guildSettings, tournament.id)).toBe(false);
    expect((await getTournament(testDb.db, GUILD, tournament.id))?.status).toBe('registration');

    const second = await makeTeam(testDb.db, 'auto-b', 1);
    await registerTeam(testDb.db, organizer, tournament.id, second.team.id);
    expect(await autoStartIfFull(context, guildSettings, tournament.id)).toBe(true);
    expect((await getTournament(testDb.db, GUILD, tournament.id))?.status).toBe('ongoing');
    expect((await listMatches(testDb.db, tournament.id)).some((match) => match.status === 'ready')).toBe(true);

    // Already started: nothing happens.
    expect(await autoStartIfFull(context, guildSettings, tournament.id)).toBe(false);
  });
});
