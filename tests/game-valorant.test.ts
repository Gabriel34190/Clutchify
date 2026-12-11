/**
 * File: game-valorant.test.ts
 * Description: Tests of the VALORANT stats module.
 * Responsibilities:
 * - Check module activation, normalisation of HenrikDev responses and error mapping.
 * HenrikDev is never called: fixtures follow its documented v2 account / v3 MMR schemas.
 */
import { describe, expect, it } from 'vitest';
import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError } from '../src/core/games/errors.js';
import { HenrikClient } from '../src/games/valorant/api/henrikClient.js';
import { buildValorantCommandData } from '../src/games/valorant/commands/valorant.js';
import { valorant } from '../src/games/valorant/index.js';
import { ValorantStatsService } from '../src/games/valorant/services/stats.js';
import { logger } from '../src/lib/logger.js';

/** HenrikDev is never called in tests: fixtures follow its documented v2 account / v3 MMR schemas. */
type Route = [RegExp, number, unknown];
function service(routes: Route[], calls: string[] = []) {
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    expect((init?.headers as Record<string, string>).Authorization).toBe('HDEV-key');
    const route = routes.find(([pattern]) => pattern.test(url));
    return new Response(JSON.stringify(route ? route[2] : { errors: [{ code: 0, message: 'nope', status: 404 }] }), { status: route ? route[1] : 404 });
  }) as typeof fetch;
  return new ValorantStatsService(new HenrikClient({ apiKey: 'HDEV-key', rateLimits: [{ max: 100, windowMs: 1000 }], fetchImpl }), logger);
}

const CARD = '9fb348bc-41a0-91ad-8a3e-818035c4e561';
const ACCOUNT: Route = [/\/valorant\/v2\/account\/Ace\/EUW$/, 200, { status: 200, data: { puuid: 'p', region: 'eu', account_level: 154, name: 'Ace', tag: 'EUW', card: CARD, title: 't', platforms: ['PC'], updated_at: 'x' } }];
const MMR = { current: { tier: { id: 18, name: 'Diamond 1' }, rr: 47, last_change: -18, elo: 1547, games_needed_for_rating: 0, rank_protection_shields: 0, games_needed_for_leaderboard: 0 }, peak: { season: { id: 's', short: 'e9a3' }, ranking_schema: 'base', tier: { id: 21, name: 'Ascendant 1' }, rr: 10 } };
const query = { id: { name: 'Ace', tag: 'EUW' }, platform: 'pc' as const };

describe('VALORANT module', () => {
  it('is disabled without a key', () => {
    expect(valorant.setup({})).toMatchObject({ status: 'disabled', reason: 'HENRIKDEV_API_KEY manquante' });
    expect(valorant.setup({ HENRIKDEV_API_KEY: 'k' }).status).toBe('enabled');
    expect(buildValorantCommandData().toJSON().name).toBe('valorant');
  });

  it('shows current and peak rank, flagged as unofficial', async () => {
    const calls: string[] = [];
    const stats = await service([ACCOUNT, [/\/valorant\/v3\/mmr\/eu\/pc\/Ace\/EUW$/, 200, { status: 200, data: MMR }]], calls).getPlayerStats(query);
    expect(stats.player).toMatchObject({ name: 'Ace#EUW', level: 154, avatarUrl: `https://media.valorant-api.com/playercards/${CARD}/smallart.png` });
    expect(stats.rank).toEqual({ label: 'Diamond 1', detail: '47 RR' });
    expect(stats.sections.map((section) => section.title)).toEqual(['Compétitif', 'Meilleur rang']);
    expect(stats.sections[0]!.lines.at(-1)!.value).toBe('-18 RR');
    expect(stats.source).toMatchObject({ official: false });
  });

  it('uses the region option and handles players without ranked data', async () => {
    const calls: string[] = [];
    const stats = await service([ACCOUNT, [/\/mmr\/na\/console\//, 404, { errors: [{ code: 25, message: 'No MMR data found for user', status: 404 }] }]], calls).getPlayerStats({ ...query, platform: 'console', region: 'na' });
    expect(calls[1]).toContain('/mmr/na/console/');
    expect(stats.rank?.label).toBe('Non classé');
    expect(stats.sections).toEqual([]);
  });

  it('maps HenrikDev error codes', async () => {
    await expect(service([[/account/, 404, { errors: [{ code: 22, message: 'Account not found', status: 404 }] }]]).getPlayerStats(query)).rejects.toBeInstanceOf(PlayerNotFoundError);
    await expect(service([[/account/, 404, { errors: [{ code: 23, message: 'Region', status: 404 }] }]]).getPlayerStats(query)).rejects.toBeInstanceOf(StatsUnavailableError);
    await expect(service([[/account/, 403, { errors: [{ code: 0, message: 'Invalid API Key', status: 403 }] }]]).getPlayerStats(query)).rejects.toBeInstanceOf(GameUnavailableError);
  });
});
