import { HttpClient } from '../../../core/http/httpClient.js';
import { ProviderRateLimiter, type RateWindow } from '../../../core/http/rateLimiter.js';
import { PLATFORMS, type Platform } from '../utils/regions.js';
import type { ChampionMastery, LeagueEntry, RiotAccount, Summoner } from './types.js';

export interface RiotClientOptions {
  apiKey: string;
  rateLimits: RateWindow[];
  fetchImpl?: typeof fetch;
}

/**
 * Thin client for the Riot endpoints used by the LoL module. Riot enforces the key's rate
 * limits per routing value (euw1, europe…), hence one limiter per host.
 */
export class RiotClient {
  private readonly hosts = new Map<string, HttpClient>();

  constructor(private readonly options: RiotClientOptions) {}

  private host(routing: string): HttpClient {
    let client = this.hosts.get(routing);
    if (!client) {
      client = new HttpClient({
        provider: 'riot',
        baseUrl: `https://${routing}.api.riotgames.com`,
        headers: { 'X-Riot-Token': this.options.apiKey },
        limiter: new ProviderRateLimiter(this.options.rateLimits),
        fetchImpl: this.options.fetchImpl,
      });
      this.hosts.set(routing, client);
    }
    return client;
  }

  getAccountByRiotId(platform: Platform, gameName: string, tagLine: string): Promise<RiotAccount> {
    return this.host(PLATFORMS[platform].region).getJson<RiotAccount>(
      `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`,
    );
  }

  getSummoner(platform: Platform, puuid: string): Promise<Summoner> {
    return this.host(platform).getJson<Summoner>(`/lol/summoner/v4/summoners/by-puuid/${encodeURIComponent(puuid)}`);
  }

  getLeagueEntries(platform: Platform, puuid: string): Promise<LeagueEntry[]> {
    return this.host(platform).getJson<LeagueEntry[]>(`/lol/league/v4/entries/by-puuid/${encodeURIComponent(puuid)}`);
  }

  getTopMasteries(platform: Platform, puuid: string, count = 3): Promise<ChampionMastery[]> {
    return this.host(platform).getJson<ChampionMastery[]>(
      `/lol/champion-mastery/v4/champion-masteries/by-puuid/${encodeURIComponent(puuid)}/top`,
      { count },
    );
  }
}
