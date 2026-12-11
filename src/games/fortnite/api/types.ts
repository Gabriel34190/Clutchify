/**
 * File: types.ts
 * Description: Response shapes of the fortnite-api.com BR stats v2 endpoint.
 * Responsibilities:
 * - Describe the fields Clutchify reads, from the endpoint docs and the official Python
 *   wrapper's models. Every stat is optional: only present values are shown.
 */
export interface FortniteStatBlock {
  score?: number;
  wins?: number;
  top3?: number;
  top5?: number;
  top10?: number;
  top25?: number;
  kills?: number;
  killsPerMatch?: number;
  deaths?: number;
  kd?: number;
  matches?: number;
  winRate?: number;
  minutesPlayed?: number;
  lastModified?: string;
}

export interface FortniteModeStats {
  overall?: FortniteStatBlock | null;
  solo?: FortniteStatBlock | null;
  duo?: FortniteStatBlock | null;
  squad?: FortniteStatBlock | null;
}

export interface FortniteBrStats {
  account: { id: string; name: string };
  battlePass?: { level: number; progress: number | null } | null;
  image?: string | null;
  stats: {
    all?: FortniteModeStats | null;
    keyboardMouse?: FortniteModeStats | null;
    gamepad?: FortniteModeStats | null;
    touch?: FortniteModeStats | null;
  };
}

export interface FortniteEnvelope<T> {
  status: number;
  data?: T;
  error?: string;
}
