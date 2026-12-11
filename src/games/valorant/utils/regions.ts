/**
 * File: regions.ts
 * Description: VALORANT regions ("affinities") and platforms accepted by the HenrikDev v3 MMR endpoint.
 * Responsibilities:
 * - List the documented affinity values with their display names.
 * - Provide type guards and Discord option choices.
 */
export const AFFINITIES = {
  eu: 'Europe',
  na: 'Amérique du Nord',
  ap: 'Asie-Pacifique',
  kr: 'Corée',
  br: 'Brésil',
  latam: 'Amérique latine',
} as const;

export type Affinity = keyof typeof AFFINITIES;
export const isAffinity = (value: string): value is Affinity => value in AFFINITIES;
export const AFFINITY_CHOICES = Object.entries(AFFINITIES).map(([value, name]) => ({ name, value }));

export type ValorantPlatform = 'pc' | 'console';
