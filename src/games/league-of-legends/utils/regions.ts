/**
 * Riot routing. Summoner, league and mastery data live on a "platform" host (euw1…);
 * Riot accounts (Riot ID → PUUID) live on a "regional" host. account-v1 is served by
 * americas, asia and europe only, and any of them can resolve any account.
 */
export const PLATFORMS = {
  euw1: { label: 'EUW', region: 'europe' },
  eun1: { label: 'EUNE', region: 'europe' },
  tr1: { label: 'TR', region: 'europe' },
  ru: { label: 'RU', region: 'europe' },
  me1: { label: 'ME', region: 'europe' },
  na1: { label: 'NA', region: 'americas' },
  br1: { label: 'BR', region: 'americas' },
  la1: { label: 'LAN', region: 'americas' },
  la2: { label: 'LAS', region: 'americas' },
  kr: { label: 'KR', region: 'asia' },
  jp1: { label: 'JP', region: 'asia' },
  oc1: { label: 'OCE', region: 'asia' },
  sg2: { label: 'SEA', region: 'asia' },
  tw2: { label: 'TW', region: 'asia' },
  vn2: { label: 'VN', region: 'asia' },
} as const;

export type Platform = keyof typeof PLATFORMS;
export type AccountRegion = (typeof PLATFORMS)[Platform]['region'];

export const isPlatform = (value: string): value is Platform => value in PLATFORMS;

export const PLATFORM_CHOICES = Object.entries(PLATFORMS).map(([value, platform]) => ({ name: platform.label, value }));
