import type { LeagueEntry } from '../api/types.js';

const TIERS: Record<string, string> = {
  IRON: 'Fer',
  BRONZE: 'Bronze',
  SILVER: 'Argent',
  GOLD: 'Or',
  PLATINUM: 'Platine',
  EMERALD: 'Émeraude',
  DIAMOND: 'Diamant',
  MASTER: 'Maître',
  GRANDMASTER: 'Grand Maître',
  CHALLENGER: 'Challenger',
};

/** Master and above have no division (Riot still sends "I"). */
const APEX = new Set(['MASTER', 'GRANDMASTER', 'CHALLENGER']);

export const QUEUES: Record<string, string> = {
  RANKED_SOLO_5x5: 'Classé Solo/Duo',
  RANKED_FLEX_SR: 'Classé Flex',
};

export function rankName(entry: Pick<LeagueEntry, 'tier' | 'rank'>): string {
  const tier = TIERS[entry.tier] ?? entry.tier;
  return APEX.has(entry.tier) ? tier : `${tier} ${entry.rank}`;
}

export function winRatePercent(wins: number, losses: number): number | undefined {
  const games = wins + losses;
  return games > 0 ? (wins / games) * 100 : undefined;
}
