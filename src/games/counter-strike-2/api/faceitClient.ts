import { HttpClient } from '../../../core/http/httpClient.js';
import { ProviderRateLimiter, type RateWindow } from '../../../core/http/rateLimiter.js';
import type { FaceitPlayer, FaceitPlayerStats } from './types.js';

export const FACEIT_GAME_ID = 'cs2';

export interface FaceitClientOptions {
  apiKey: string;
  rateLimits: RateWindow[];
  fetchImpl?: typeof fetch;
}

/** FACEIT Data API v4 (server-side key, "Authorization: Bearer <key>"). */
export class FaceitClient {
  private readonly http: HttpClient;

  constructor(options: FaceitClientOptions) {
    this.http = new HttpClient({
      provider: 'faceit',
      baseUrl: 'https://open.faceit.com/data/v4',
      headers: { Authorization: `Bearer ${options.apiKey}` },
      limiter: new ProviderRateLimiter(options.rateLimits),
      fetchImpl: options.fetchImpl,
    });
  }

  getPlayerByNickname(nickname: string): Promise<FaceitPlayer> {
    return this.http.getJson<FaceitPlayer>('/players', { nickname });
  }

  /** Lookup by the player's ID on the game platform (SteamID64 for CS2). */
  getPlayerBySteamId(steamId64: string): Promise<FaceitPlayer> {
    return this.http.getJson<FaceitPlayer>('/players', { game: FACEIT_GAME_ID, game_player_id: steamId64 });
  }

  getPlayerStats(playerId: string): Promise<FaceitPlayerStats> {
    return this.http.getJson<FaceitPlayerStats>(`/players/${encodeURIComponent(playerId)}/stats/${FACEIT_GAME_ID}`);
  }
}
