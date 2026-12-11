/**
 * File: henrikClient.ts
 * Description: HTTP client for the unofficial HenrikDev VALORANT API.
 * Responsibilities:
 * - Send authenticated requests (raw key in the Authorization header, no "Bearer" prefix).
 * - Apply the module's own outgoing rate limit.
 * - Unwrap the { status, data } envelope.
 * Riot's own VALORANT API requires a production key and player opt-in (RSO), hence this API.
 */
import { HttpClient } from '../../../core/http/httpClient.js';
import { ProviderRateLimiter, type RateWindow } from '../../../core/http/rateLimiter.js';
import type { Affinity, ValorantPlatform } from '../utils/regions.js';
import type { Envelope, HenrikAccount, HenrikMmr } from './types.js';

export interface HenrikClientOptions {
  apiKey: string;
  rateLimits: RateWindow[];
  fetchImpl?: typeof fetch;
}

export class HenrikClient {
  private readonly http: HttpClient;

  constructor(options: HenrikClientOptions) {
    this.http = new HttpClient({
      provider: 'henrikdev',
      baseUrl: 'https://api.henrikdev.xyz',
      headers: { Authorization: options.apiKey },
      limiter: new ProviderRateLimiter(options.rateLimits),
      // Henrik also calls Riot behind the scenes: give it a bit more time.
      timeoutMs: 12_000,
      fetchImpl: options.fetchImpl,
    });
  }

  async getAccount(name: string, tag: string): Promise<HenrikAccount> {
    const response = await this.http.getJson<Envelope<HenrikAccount>>(`/valorant/v2/account/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`);
    return response.data;
  }

  async getMmr(affinity: Affinity, platform: ValorantPlatform, name: string, tag: string): Promise<HenrikMmr> {
    const response = await this.http.getJson<Envelope<HenrikMmr>>(
      `/valorant/v3/mmr/${affinity}/${platform}/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`,
    );
    return response.data;
  }
}
