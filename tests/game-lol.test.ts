import { describe, expect, it } from 'vitest';
import { GameUnavailableError, PlayerNotFoundError } from '../src/core/games/errors.js';
import { DataDragon } from '../src/games/league-of-legends/api/dataDragon.js';
import { RiotClient } from '../src/games/league-of-legends/api/riotClient.js';
import { buildLolCommandData } from '../src/games/league-of-legends/commands/lol.js';
import { readLolConfig } from '../src/games/league-of-legends/config.js';
import { leagueOfLegends } from '../src/games/league-of-legends/index.js';
import { LolStatsService } from '../src/games/league-of-legends/services/stats.js';
import { rankName } from '../src/games/league-of-legends/utils/ranks.js';
import { parseRiotId } from '../src/games/league-of-legends/utils/riotId.js';
import { logger } from '../src/lib/logger.js';

/**
 * The Riot API is never called in tests: responses below follow the documented shapes
 * (account-v1, summoner-v4, league-v4, champion-mastery-v4, Data Dragon).
 */
type Route = [RegExp, number, unknown];

function fakeFetch(routes: Route[], calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('riotgames.com')) expect((init?.headers as Record<string, string>)['X-Riot-Token']).toBe('RGAPI-test');
    const route = routes.find(([pattern]) => pattern.test(url));
    if (!route) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(route[2]), { status: route[1], headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const DDRAGON: Route[] = [
  [/api\/versions\.json$/, 200, ['15.24.1', '15.23.1']],
  [/champion\.json$/, 200, { data: { Ahri: { key: '103', name: 'Ahri' }, Yasuo: { key: '157', name: 'Yasuo' } } }],
];

function service(routes: Route[], calls: string[] = []) {
  const fetchImpl = fakeFetch([...routes, ...DDRAGON], calls);
  return new LolStatsService(new RiotClient({ apiKey: 'RGAPI-test', rateLimits: [{ max: 100, windowMs: 1000 }], fetchImpl }), new DataDragon(fetchImpl), logger);
}

const ACCOUNT: Route = [/europe\.api\.riotgames\.com\/riot\/account\/v1\/accounts\/by-riot-id\/Some%20One\/EUW$/, 200, { puuid: 'P1', gameName: 'Some One', tagLine: 'EUW' }];
const SUMMONER: Route = [/euw1\.api\.riotgames\.com\/lol\/summoner\/v4\/summoners\/by-puuid\/P1$/, 200, { puuid: 'P1', profileIconId: 29, summonerLevel: 312 }];

describe('LoL utils', () => {
  it('parses Riot IDs', () => {
    expect(parseRiotId('  Some One # EUW ')).toEqual({ gameName: 'Some One', tagLine: 'EUW' });
    expect(() => parseRiotId('NoTag')).toThrow(/Riot ID invalide/);
  });
  it('names ranks without division for apex tiers', () => {
    expect(rankName({ tier: 'GOLD', rank: 'II' })).toBe('Or II');
    expect(rankName({ tier: 'CHALLENGER', rank: 'I' })).toBe('Challenger');
  });
  it('reads its own configuration', () => {
    const config = readLolConfig({ RIOT_API_KEY: ' k ', LOL_DEFAULT_PLATFORM: 'NA1', RIOT_RATE_LIMITS: '500/10,30000/600' });
    expect(config).toEqual({ ok: true, value: { enabled: true, apiKey: 'k', defaultPlatform: 'na1', rateLimits: [{ max: 500, windowMs: 10_000 }, { max: 30000, windowMs: 600_000 }] } });
    expect(readLolConfig({ LOL_DEFAULT_PLATFORM: 'mars' }).ok).toBe(false);
  });
});

describe('LoL module', () => {
  it('is disabled without a key, enabled with one', () => {
    expect(leagueOfLegends.setup({})).toMatchObject({ status: 'disabled', reason: 'RIOT_API_KEY manquante' });
    expect(leagueOfLegends.setup({ RIOT_API_KEY: 'k', LOL_ENABLED: 'false' })).toMatchObject({ status: 'disabled' });
    const enabledModule = leagueOfLegends.setup({ RIOT_API_KEY: 'k' });
    expect(enabledModule.status).toBe('enabled');
  });

  it('has a valid command definition', () => {
    const json = buildLolCommandData().toJSON();
    expect(json.name).toBe('lol');
    expect(JSON.stringify(json).length).toBeLessThan(4000);
  });

  it('builds ranked and mastery stats from the API', async () => {
    const calls: string[] = [];
    const statsService = service(
      [
        ACCOUNT,
        SUMMONER,
        [/entries\/by-puuid\/P1$/, 200, [
          { queueType: 'RANKED_FLEX_SR', tier: 'SILVER', rank: 'I', leaguePoints: 10, wins: 5, losses: 5 },
          { queueType: 'RANKED_SOLO_5x5', tier: 'GOLD', rank: 'II', leaguePoints: 45, wins: 30, losses: 20, hotStreak: true },
        ]],
        [/champion-masteries\/by-puuid\/P1\/top\?count=3$/, 200, [{ championId: 103, championLevel: 7, championPoints: 245000 }, { championId: 999, championLevel: 5, championPoints: 1000 }]],
      ],
      calls,
    );
    const stats = await statsService.getPlayerStats({ gameName: 'Some One', tagLine: 'EUW' }, 'euw1');
    expect(stats.player).toMatchObject({ name: 'Some One#EUW', level: 312, avatarUrl: 'https://ddragon.leagueoflegends.com/cdn/15.24.1/img/profileicon/29.png' });
    expect(stats.rank).toEqual({ label: 'Or II (Solo/Duo)', detail: '45 LP' });
    expect(stats.sections.map((section) => section.title)).toEqual(['Classé Solo/Duo', 'Classé Flex', 'Meilleurs champions (maîtrise)']);
    expect(stats.sections[0]!.lines.find((line) => line.label === 'Taux de victoire')?.value).toBe('60 %');
    expect(stats.sections[2]!.lines.map((line) => line.label)).toEqual(['Ahri', 'Champion n°999']);
    expect(stats.source.official).toBe(true);

    // Second call within the TTL comes from the cache.
    const before = calls.length;
    await statsService.getPlayerStats({ gameName: 'some one', tagLine: 'euw' }, 'euw1');
    expect(calls.length).toBe(before);
  });

  it('shows an unranked player without inventing a rank, even if mastery fails', async () => {
    const statsService = service([ACCOUNT, SUMMONER, [/entries\/by-puuid\/P1$/, 200, []], [/champion-masteries/, 503, {}]]);
    const stats = await statsService.getPlayerStats({ gameName: 'Some One', tagLine: 'EUW' }, 'euw1');
    expect(stats.rank?.label).toMatch(/Non classé/);
    expect(stats.sections).toEqual([]);
  });

  it('maps Riot errors', async () => {
    await expect(service([]).getPlayerStats({ gameName: 'Some One', tagLine: 'EUW' }, 'euw1')).rejects.toBeInstanceOf(PlayerNotFoundError);
    await expect(service([[/accounts\/by-riot-id/, 403, { status: { message: 'Forbidden' } }]]).getPlayerStats({ gameName: 'Some One', tagLine: 'EUW' }, 'euw1')).rejects.toBeInstanceOf(GameUnavailableError);
    await expect(service([ACCOUNT]).getPlayerStats({ gameName: 'Some One', tagLine: 'EUW' }, 'euw1')).rejects.toThrow(/pas de profil League of Legends/);
  });
});
