/**
 * FACEIT Data API v4 shapes (fields Clutchify reads), from the official swagger
 * (open.faceit.com/data/v4/docs/swagger.json).
 */
export interface FaceitGameDetail {
  faceit_elo?: number;
  skill_level?: number;
  region?: string;
  game_player_name?: string;
}

export interface FaceitPlayer {
  player_id: string;
  nickname: string;
  avatar?: string;
  country?: string;
  /** Contains a "{lang}" placeholder, e.g. https://www.faceit.com/{lang}/players/nick */
  faceit_url?: string;
  verified?: boolean;
  games?: Record<string, FaceitGameDetail | undefined>;
}

/**
 * `lifetime` is a free-form object in the swagger (no named properties): its keys are read
 * defensively and only the ones actually present are shown.
 */
export interface FaceitPlayerStats {
  player_id: string;
  game_id: string;
  lifetime?: Record<string, unknown>;
}
