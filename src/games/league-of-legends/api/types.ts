/**
 * Riot API response shapes (only the fields Clutchify reads), from the official docs:
 * account-v1, summoner-v4, league-v4, champion-mastery-v4. See developer.riotgames.com/apis.
 */
export interface RiotAccount {
  puuid: string;
  gameName?: string;
  tagLine?: string;
}

export interface Summoner {
  puuid: string;
  profileIconId: number;
  summonerLevel: number;
}

export interface LeagueEntry {
  queueType: string;
  tier: string;
  rank: string;
  leaguePoints: number;
  wins: number;
  losses: number;
  hotStreak?: boolean;
}

export interface ChampionMastery {
  championId: number;
  championLevel: number;
  championPoints: number;
}
