/**
 * File: types.ts
 * Description: Response shapes of the HenrikDev VALORANT API used by the module.
 * Responsibilities:
 * - Describe only the fields Clutchify reads, as documented on docs.henrikdev.xyz (v4.x):
 *   GET /valorant/v2/account/{name}/{tag} and GET /valorant/v3/mmr/{affinity}/{platform}/{name}/{tag}.
 */
export interface Envelope<T> {
  status: number;
  data: T;
}

export interface HenrikAccount {
  puuid: string;
  region: string;
  account_level: number;
  name: string;
  tag: string;
  /** Player card UUID. */
  card?: string;
  title?: string;
  platforms?: string[];
}

export interface HenrikTier {
  id: number;
  name: string;
}

export interface HenrikMmr {
  current: {
    tier: HenrikTier;
    rr: number;
    last_change: number;
    elo: number;
    games_needed_for_rating: number;
  };
  peak?: {
    season?: { id: string; short: string };
    tier: HenrikTier;
    rr: number;
  } | null;
}

/** Error body: { errors: [{ code, message, status }] }. */
export interface HenrikErrorBody {
  errors?: { code?: number; message?: string; status?: number }[];
}
