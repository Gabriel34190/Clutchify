/**
 * File: fortniteApiClient.ts
 * Description: HTTP client for the unofficial fortnite-api.com stats endpoint.
 * Responsibilities:
 * - Send authenticated requests (raw key in the Authorization header).
 * - Apply the module's own outgoing rate limit.
 * - Unwrap the { status, data, error } envelope.
 * Epic publishes no player stats API, hence this third-party service.
 */
import { HttpClient } from '../../../core/http/httpClient.js';
import { ProviderRateLimiter, type RateWindow } from '../../../core/http/rateLimiter.js';
import type { FortniteBrStats, FortniteEnvelope } from './types.js';

export type AccountType = 'epic' | 'psn' | 'xbl';
export type TimeWindow = 'lifetime' | 'season';

export interface FortniteApiClientOptions {
  apiKey: string;
  rateLimits: RateWindow[];
  fetchImpl?: typeof fetch;
}

export class FortniteApiClient {
  private readonly http: HttpClient;

  constructor(options: FortniteApiClientOptions) {
    this.http = new HttpClient({
      provider: 'fortnite-api',
      baseUrl: 'https://fortnite-api.com',
      headers: { Authorization: options.apiKey },
      limiter: new ProviderRateLimiter(options.rateLimits),
      fetchImpl: options.fetchImpl,
    });
  }

  async getBrStats(name: string, accountType: AccountType, timeWindow: TimeWindow): Promise<FortniteBrStats> {
    const response = await this.http.getJson<FortniteEnvelope<FortniteBrStats>>('/v2/stats/br/v2', { name, accountType, timeWindow });
    if (!response.data) throw new Error(`fortnite-api: empty response (${response.error ?? 'no error'})`);
    return response.data;
  }
}
