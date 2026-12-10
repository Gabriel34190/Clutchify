import { HttpClient } from '../../../core/http/httpClient.js';
import { ProviderRateLimiter, type RateWindow } from '../../../core/http/rateLimiter.js';
import type { Affinity, ValorantPlatform } from '../utils/regions.js';
import type { Envelope, HenrikAccount, HenrikMmr } from './types.js';

export interface HenrikClientOptions {
  apiKey: string;
  rateLimits: RateWindow[];
  fetchImpl?: typeof fetch;
}

/**
 * HenrikDev unofficial VALORANT API (Riot's own VALORANT API needs a production key + RSO).
 * The key goes in the Authorization header, without a "Bearer" prefix.
 */
export class HenrikClient {
  private readonly http: HttpClient;

  constructor(opts: HenrikClientOptions) {
    this.http = new HttpClient({
      provider: 'henrikdev',
      baseUrl: 'https://api.henrikdev.xyz',
      headers: { Authorization: opts.apiKey },
      limiter: new ProviderRateLimiter(opts.rateLimits),
      // Henrik also calls Riot behind the scenes: give it a bit more time.
      timeoutMs: 12_000,
      fetchImpl: opts.fetchImpl,
    });
  }

  async getAccount(name: string, tag: string): Promise<HenrikAccount> {
    const r = await this.http.getJson<Envelope<HenrikAccount>>(`/valorant/v2/account/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`);
    return r.data;
  }

  async getMmr(affinity: Affinity, platform: ValorantPlatform, name: string, tag: string): Promise<HenrikMmr> {
    const r = await this.http.getJson<Envelope<HenrikMmr>>(
      `/valorant/v3/mmr/${affinity}/${platform}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`,
    );
    return r.data;
  }
}
