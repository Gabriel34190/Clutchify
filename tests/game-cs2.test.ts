import { describe, expect, it } from 'vitest';
import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError } from '../src/core/games/errors.js';
import { FaceitClient } from '../src/games/counter-strike-2/api/faceitClient.js';
import { buildCs2CommandData } from '../src/games/counter-strike-2/commands/cs2.js';
import { counterStrike2 } from '../src/games/counter-strike-2/index.js';
import { Cs2StatsService } from '../src/games/counter-strike-2/services/stats.js';
import { parsePlayerQuery } from '../src/games/counter-strike-2/utils/playerQuery.js';
import { logger } from '../src/lib/logger.js';

/** FACEIT is never called in tests: fixtures follow the swagger's Player / PlayerStats shapes. */
type Route = [RegExp, number, unknown];
function service(routes: Route[], calls: string[] = []) {
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer fk');
    const route = routes.find(([pattern]) => pattern.test(url));
    return new Response(JSON.stringify(route ? route[2] : { errors: [] }), { status: route ? route[1] : 404 });
  }) as typeof fetch;
  return new Cs2StatsService(new FaceitClient({ apiKey: 'fk', rateLimits: [{ max: 100, windowMs: 1000 }], fetchImpl }), logger);
}

const PLAYER = {
  player_id: 'uuid-1',
  nickname: 'Shooter',
  avatar: 'https://cdn.faceit.com/a.png',
  country: 'fr',
  faceit_url: 'https://www.faceit.com/{lang}/players/Shooter',
  games: { cs2: { faceit_elo: 2105, skill_level: 10, region: 'EU' } },
};

describe('CS2 player query', () => {
  it('accepts nicknames, SteamID64 and profile links', () => {
    expect(parsePlayerQuery(' Shooter ')).toEqual({ kind: 'nickname', nickname: 'Shooter' });
    expect(parsePlayerQuery('76561198000000000')).toEqual({ kind: 'steam', steamId64: '76561198000000000' });
    expect(parsePlayerQuery('https://steamcommunity.com/profiles/76561198000000000/')).toEqual({ kind: 'steam', steamId64: '76561198000000000' });
    expect(() => parsePlayerQuery('https://steamcommunity.com/id/custom')).toThrow(/personnalisés/);
    expect(() => parsePlayerQuery('a b')).toThrow();
  });
});

describe('CS2 module', () => {
  it('is disabled without a key', () => {
    expect(counterStrike2.setup({})).toMatchObject({ status: 'disabled', reason: 'FACEIT_API_KEY manquante' });
    expect(counterStrike2.setup({ FACEIT_API_KEY: 'k' }).status).toBe('enabled');
    expect(buildCs2CommandData().toJSON().name).toBe('cs2');
  });

  it('shows level, Elo and only the lifetime stats actually returned', async () => {
    const calls: string[] = [];
    const stats = await service(
      [
        [/\/players\?nickname=Shooter$/, 200, PLAYER],
        [/\/players\/uuid-1\/stats\/cs2$/, 200, { player_id: 'uuid-1', game_id: 'cs2', lifetime: { Matches: '812', 'Win Rate %': '54', 'Average K/D Ratio': '1.21', 'Recent Results': ['1', '0', '1'], Unknown: 'x' } }],
      ],
      calls,
    ).getPlayerStats({ kind: 'nickname', nickname: 'Shooter' });
    expect(stats.rank).toEqual({ label: 'Niveau FACEIT 10', detail: expect.stringMatching(/^2\s?105 Elo$/) });
    expect(stats.player.profileUrl).toBe('https://www.faceit.com/fr/players/Shooter');
    expect(stats.sections[0]!.lines.map((line) => line.label)).toEqual(['Matchs', 'Taux de victoire', 'K/D moyen', 'Derniers matchs']);
    expect(stats.sections[0]!.lines.at(-1)!.value).toBe('🟩🟥🟩');
  });

  it('looks players up by SteamID64', async () => {
    const calls: string[] = [];
    await service([[/game_player_id=76561198000000000/, 200, PLAYER], [/stats\/cs2$/, 404, {}]], calls).getPlayerStats({ kind: 'steam', steamId64: '76561198000000000' });
    expect(calls[0]).toContain('game=cs2');
  });

  it('maps errors', async () => {
    await expect(service([]).getPlayerStats({ kind: 'nickname', nickname: 'Nobody' })).rejects.toBeInstanceOf(PlayerNotFoundError);
    await expect(service([[/players/, 200, { ...PLAYER, games: { csgo: {} } }]]).getPlayerStats({ kind: 'nickname', nickname: 'Shooter' })).rejects.toBeInstanceOf(StatsUnavailableError);
    await expect(service([[/players/, 401, {}]]).getPlayerStats({ kind: 'nickname', nickname: 'Shooter' })).rejects.toBeInstanceOf(GameUnavailableError);
  });
});
