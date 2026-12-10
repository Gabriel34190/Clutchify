/**
 * fortnite-api.com BR stats v2 shapes (fields Clutchify reads), from its endpoint docs and
 * the official Python wrapper's models. Every stat is optional: only present values are shown.
 */
export interface FnStats {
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

export interface FnModeStats {
  overall?: FnStats | null;
  solo?: FnStats | null;
  duo?: FnStats | null;
  squad?: FnStats | null;
}

export interface FnBrStats {
  account: { id: string; name: string };
  battlePass?: { level: number; progress: number | null } | null;
  image?: string | null;
  stats: {
    all?: FnModeStats | null;
    keyboardMouse?: FnModeStats | null;
    gamepad?: FnModeStats | null;
    touch?: FnModeStats | null;
  };
}

export interface FnEnvelope<T> {
  status: number;
  data?: T;
  error?: string;
}
