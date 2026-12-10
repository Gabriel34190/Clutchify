/** HenrikDev v3 MMR "affinity" values (documented enum) and platforms. */
export const AFFINITIES = {
  eu: 'Europe',
  na: 'Amérique du Nord',
  ap: 'Asie-Pacifique',
  kr: 'Corée',
  br: 'Brésil',
  latam: 'Amérique latine',
} as const;

export type Affinity = keyof typeof AFFINITIES;
export const isAffinity = (v: string): v is Affinity => v in AFFINITIES;
export const AFFINITY_CHOICES = Object.entries(AFFINITIES).map(([value, name]) => ({ name, value }));

export type ValorantPlatform = 'pc' | 'console';
