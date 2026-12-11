import { SlashCommandBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { TtlCache } from '../src/core/cache/ttlCache.js';
import { GameUnavailableError, PlayerNotFoundError, toGameError } from '../src/core/games/errors.js';
import { loadGameModules } from '../src/core/games/registry.js';
import { buildStatsEmbed } from '../src/core/games/statsEmbed.js';
import type { GameModuleDefinition } from '../src/core/games/types.js';
import { HttpClient, HttpError, retryAfterMs } from '../src/core/http/httpClient.js';
import { ProviderRateLimiter, RateLimitExceededError } from '../src/core/http/rateLimiter.js';
import { logger } from '../src/lib/logger.js';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('ProviderRateLimiter', () => {
  it('applies every window and fails fast beyond maxWait', async () => {
    let now = 0;
    const lim = new ProviderRateLimiter(
      [
        { max: 2, windowMs: 1000 },
        { max: 3, windowMs: 60_000 },
      ],
      500,
      () => now,
      async (delayMs) => {
        now += delayMs;
      },
    );
    await lim.acquire();
    await lim.acquire();
    expect(lim.waitTime()).toBe(1000);
    now = 1000;
    await lim.acquire(); // 3rd: allowed by the 1 s window
    expect(lim.waitTime()).toBe(59_000);
    await expect(lim.acquire()).rejects.toBeInstanceOf(RateLimitExceededError);
    // A rejection does not jam the queue.
    now = 61_000;
    await expect(lim.acquire()).resolves.toBeUndefined();
  });
});

describe('TtlCache', () => {
  it('expires, evicts the oldest and merges concurrent loads', async () => {
    let now = 0;
    const cache = new TtlCache<number>(2, () => now);
    cache.set('a', 1, 100);
    now = 100;
    expect(cache.get('a')).toBeUndefined();
    cache.set('a', 1, 1000);
    cache.set('b', 2, 1000);
    cache.set('c', 3, 1000);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.size).toBe(2);

    let calls = 0;
    const loader = async () => {
      calls++;
      return 42;
    };
    const [first, second] = await Promise.all([cache.getOrLoad('k', 1000, loader), cache.getOrLoad('k', 1000, loader)]);
    expect([first, second, calls]).toEqual([42, 42, 1]);
    await expect(cache.getOrLoad('err', 1000, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(cache.get('err')).toBeUndefined();
  });
});

describe('HttpClient', () => {
  it('sends headers, encodes the query and returns JSON', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const http = new HttpClient({
      provider: 't',
      baseUrl: 'https://api.test/v1/',
      headers: { Authorization: 'k' },
      fetchImpl: async (url, init) => {
        seen = { url: String(url), headers: init?.headers as Record<string, string> };
        return json(200, { ok: true });
      },
    });
    expect(await http.getJson('/stats', { name: 'A B', skip: undefined })).toEqual({ ok: true });
    expect(seen?.url).toBe('https://api.test/v1/stats?name=A+B');
    expect(seen?.headers.Authorization).toBe('k');
  });

  it('retries once after a short Retry-After, then reports rate limiting', async () => {
    let calls = 0;
    const http = new HttpClient({
      provider: 't',
      baseUrl: 'https://api.test',
      fetchImpl: async () => {
        calls++;
        return json(429, {}, { 'retry-after': '0' });
      },
    });
    await expect(http.getJson('/x')).rejects.toMatchObject({ kind: 'rate_limited', status: 429 });
    expect(calls).toBe(2);
  });

  it('does not wait for a long Retry-After', async () => {
    let calls = 0;
    const http = new HttpClient({
      provider: 't',
      baseUrl: 'https://api.test',
      fetchImpl: async () => {
        calls++;
        return json(429, {}, { 'retry-after': '120' });
      },
    });
    await expect(http.getJson('/x')).rejects.toMatchObject({ retryAfterMs: 120_000 });
    expect(calls).toBe(1);
  });

  it('keeps 4xx bodies and does not retry them', async () => {
    let calls = 0;
    const http = new HttpClient({
      provider: 't',
      baseUrl: 'https://api.test',
      fetchImpl: async () => {
        calls++;
        return json(404, { message: 'nope' });
      },
    });
    await expect(http.getJson('/x')).rejects.toMatchObject({ kind: 'http', status: 404, body: { message: 'nope' } });
    expect(calls).toBe(1);
  });

  it('turns a timeout into an HttpError after one retry', async () => {
    let calls = 0;
    const http = new HttpClient({
      provider: 't',
      baseUrl: 'https://api.test',
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_res, rej) => {
          calls++;
          init?.signal?.addEventListener('abort', () => rej(init.signal!.reason));
        }),
    });
    await expect(http.getJson('/x')).rejects.toMatchObject({ kind: 'timeout' });
    expect(calls).toBe(2);
  });

  it('reads Retry-After and X-RateLimit-Reset', () => {
    expect(retryAfterMs(new Headers({ 'retry-after': '3' }))).toBe(3000);
    expect(retryAfterMs(new Headers({ 'x-ratelimit-reset': '10' }))).toBe(10_000);
    expect(retryAfterMs(new Headers({ 'x-ratelimit-reset': '2000000010' }), 2_000_000_000_000)).toBe(10_000);
    expect(retryAfterMs(new Headers())).toBeUndefined();
  });
});

describe('toGameError', () => {
  it('maps transport failures to friendly errors', () => {
    expect(toGameError('X', new HttpError('http', 404, 'u'), logger)).toBeInstanceOf(PlayerNotFoundError);
    expect(toGameError('X', new HttpError('timeout', 0, 'u'), logger)).toBeInstanceOf(GameUnavailableError);
    const keyErr = toGameError('X', new HttpError('http', 403, 'u'), logger);
    expect(keyErr).toBeInstanceOf(GameUnavailableError);
    expect(keyErr.message).not.toMatch(/key|clé/i);
  });
});

describe('loadGameModules', () => {
  const fakeCommand = (name: string) => ({ data: new SlashCommandBuilder().setName(name).setDescription('d'), execute: async () => {} });

  it('isolates a failing or disabled module from the others', () => {
    const definitions: GameModuleDefinition[] = [
      { id: 'broken', name: 'Broken', setup: () => { throw new Error('boom'); } },
      { id: 'off', name: 'Off', setup: () => ({ status: 'disabled', reason: 'no key' }) },
      { id: 'ok', name: 'Ok', setup: () => ({ status: 'enabled', commands: [fakeCommand('ok')] }) },
      { id: 'dup', name: 'Dup', setup: () => ({ status: 'enabled', commands: [fakeCommand('ok')] }) },
    ];
    const loaded = loadGameModules(definitions, {});
    expect(loaded.commands.map((command) => command.data.name)).toEqual(['ok']);
    expect(loaded.statuses.map((status) => [status.id, status.enabled])).toEqual([
      ['broken', false],
      ['off', false],
      ['ok', true],
      ['dup', false],
    ]);
  });
});

describe('buildStatsEmbed', () => {
  it('renders the normalised stats and flags unofficial sources', () => {
    const embedJson = buildStatsEmbed({
      game: { id: 'g', name: 'Game', color: 0x123456 },
      player: { name: 'Player#EUW', level: 120 },
      rank: { label: 'Gold II', detail: '45 LP' },
      sections: [{ title: 'Classée', lines: [{ label: 'Victoires', value: '12' }] }, { title: 'Vide', lines: [] }],
      source: { name: 'Example', official: false },
    }).toJSON();
    expect(embedJson.title).toBe('Player#EUW');
    expect(embedJson.description).toContain('Gold II');
    expect(embedJson.fields).toHaveLength(1);
    expect(embedJson.footer?.text).toContain('non officiel');
  });
});
