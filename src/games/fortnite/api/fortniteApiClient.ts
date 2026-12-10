import { HttpClient } from '../../../core/http/httpClient.js';
import { ProviderRateLimiter, type RateWindow } from '../../../core/http/rateLimiter.js';
import type { FnBrStats, FnEnvelope } from './types.js';

export type AccountType = 'epic' | 'psn' | 'xbl';
export type TimeWindow = 'lifetime' | 'season';

export interface FortniteApiClientOptions {
  apiKey: string;
  rateLimits: RateWindow[];
  fetchImpl?: typeof fetch;
}

/**
 * fortnite-api.com (unofficial; Epic publishes no player stats API). The stats endpoint
 * requires a key, sent as the raw Authorization header value.
 */
export class FortniteApiClient {
  private readonly http: HttpClient;

  constructor(opts: FortniteApiClientOptions) {
    this.http = new HttpClient({
      provider: 'fortnite-api',
      baseUrl: 'https://fortnite-api.com',
      headers: { Authorization: opts.apiKey },
      limiter: new ProviderRateLimiter(opts.rateLimits),
      fetchImpl: opts.fetchImpl,
    });
  }

  async getBrStats(name: string, accountType: AccountType, timeWindow: TimeWindow): Promise<FnBrStats> {
    const r = await this.http.getJson<FnEnvelope<FnBrStats>>('/v2/stats/br/v2', { name, accountType, timeWindow });
    if (!r.data) throw new Error(`fortnite-api: empty response (${r.error ?? 'no error'})`);
    return r.data;
  }
}
