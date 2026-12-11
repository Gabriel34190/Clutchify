import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiServer } from '../src/api/server.js';
import type { DbHandle } from '../src/db/client.js';
import { logger } from '../src/lib/logger.js';
import { createTestDb } from './helpers/db.js';
import { GUILD, makeTeam } from './helpers/fixtures.js';

let testDb: DbHandle;
let base: string;
let server: ReturnType<typeof createApiServer>;
const TOKEN = 'test-token-0123456789';

beforeAll(async () => {
  testDb = await createTestDb();
  server = createApiServer({ db: testDb.db, token: TOKEN, logger });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await testDb.close();
});

const get = (path: string, token = TOKEN) => fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = async (path: string): Promise<any> => (await get(path)).json();

describe('HTTP API', () => {
  it('exposes health without auth and protects /v1', async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await get(`/v1/guilds/${GUILD}/teams`, 'wrong')).status).toBe(401);
    expect((await fetch(`${base}/v1/guilds/${GUILD}/teams`)).status).toBe(401);
  });

  it('returns guild-scoped data', async () => {
    const { team, captainId } = await makeTeam(testDb.db, 'ApiTeam', 1);
    const list = await body(`/v1/guilds/${GUILD}/teams`);
    expect(list.data.map((team: { name: string }) => team.name)).toContain('ApiTeam');
    const detail = await body(`/v1/guilds/${GUILD}/teams/${team.id}`);
    expect(detail.data.roster).toHaveLength(2);
    expect((await get(`/v1/guilds/100000000000000777/teams/${team.id}`)).status).toBe(404);
    const player = await body(`/v1/guilds/${GUILD}/players/${captainId}`);
    expect(player.data.teams[0].name).toBe('ApiTeam');
    expect((await get(`/v1/guilds/${GUILD}/leaderboard?type=bogus`)).status).toBe(400);
    expect((await get(`/v1/guilds/${GUILD}/leaderboard?type=teams`)).status).toBe(200);
  });
});
