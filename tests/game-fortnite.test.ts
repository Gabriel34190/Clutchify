/**
 * File: game-fortnite.test.ts
 * Description: Tests of the Fortnite stats module.
 * Responsibilities:
 * - Check module activation, normalisation of fortnite-api.com responses and error mapping.
 * fortnite-api.com is never called: fixtures follow its BR stats v2 model.
 */
import { describe, expect, it } from 'vitest';
import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError } from '../src/core/games/errors.js';
import { FortniteApiClient } from '../src/games/fortnite/api/fortniteApiClient.js';
import { buildFortniteCommandData } from '../src/games/fortnite/commands/fortnite.js';
import { fortnite } from '../src/games/fortnite/index.js';
import { FortniteStatsService } from '../src/games/fortnite/services/stats.js';
import { logger } from '../src/lib/logger.js';

/** fortnite-api.com is never called in tests: fixtures follow its BR stats v2 model. */
function service(status: number, body: unknown, calls: string[] = []) {
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(String(input));
    expect((init?.headers as Record<string, string>).Authorization).toBe('fn-key');
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return new FortniteStatsService(new FortniteApiClient({ apiKey: 'fn-key', rateLimits: [{ max: 100, windowMs: 1000 }], fetchImpl }), logger);
}

const query = { name: 'Ninja', accountType: 'epic' as const, timeWindow: 'lifetime' as const };
const STATS = {
  status: 200,
  data: {
    account: { id: 'a1', name: 'Ninja' },
    battlePass: { level: 87, progress: 40 },
    image: null,
    stats: {
      all: {
        overall: { score: 1, wins: 50, top10: 300, kills: 4000, killsPerMatch: 4, deaths: 950, kd: 4.21, matches: 1000, winRate: 5, minutesPlayed: 12000, lastModified: '2026-12-01T00:00:00Z' },
        solo: { wins: 20, matches: 400, kd: 5.1 },
        duo: null,
        squad: { wins: 30, matches: 600, kd: 3.5 },
      },
      keyboardMouse: null,
      gamepad: null,
      touch: null,
    },
  },
};

describe('Fortnite module', () => {
  it('is disabled without a key', () => {
    expect(fortnite.setup({})).toMatchObject({ status: 'disabled', reason: 'FORTNITE_API_KEY manquante' });
    expect(fortnite.setup({ FORTNITE_API_KEY: 'k' }).status).toBe('enabled');
    expect(buildFortniteCommandData().toJSON().name).toBe('fortnite');
  });

  it('shows the stats returned, flagged as unofficial', async () => {
    const calls: string[] = [];
    const stats = await service(200, STATS, calls).getPlayerStats(query);
    expect(calls[0]).toBe('https://fortnite-api.com/v2/stats/br/v2?name=Ninja&accountType=epic&timeWindow=lifetime');
    expect(stats.player.subtitle).toContain('niveau 87');
    expect(stats.sections.map((section) => section.title)).toEqual(['Carrière', 'Solo', 'Section']);
    const lines = Object.fromEntries(stats.sections[0]!.lines.map((line) => [line.label, line.value]));
    expect(lines['Taux de victoire']).toBe('5 %');
    expect(lines['K/D']).toBe('4,21');
    expect(stats.source.official).toBe(false);
  });

  it('distinguishes private stats from a bad key', async () => {
    await expect(service(403, { status: 403, error: "the requested account's stats are not public" }).getPlayerStats(query)).rejects.toBeInstanceOf(StatsUnavailableError);
    await expect(service(403, { status: 403, error: 'invalid api key' }).getPlayerStats(query)).rejects.toBeInstanceOf(GameUnavailableError);
    await expect(service(404, { status: 404, error: 'the requested account does not exist' }).getPlayerStats(query)).rejects.toBeInstanceOf(PlayerNotFoundError);
  });
});
