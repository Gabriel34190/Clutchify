/**
 * File: roundScore.ts
 * Description: Turns "who won each round" picks into a match score.
 * Responsibilities:
 * - Encode / decode round picks as a compact string ("121" = team 1, team 2, team 1).
 * - Compute the running score and tell when the series is decided (best-of-N).
 * Pure functions: no database or Discord access, so the round picker stays stateless.
 */
import { UserError } from '../lib/errors.js';

export type RoundWinner = 1 | 2;

export interface RoundScore {
  score1: number;
  score2: number;
  /** Rounds a team needs to win the series (2 in a Bo3). */
  winsNeeded: number;
  /** Slot of the series winner once decided, otherwise null. */
  winner: RoundWinner | null;
}

/** Decodes picks such as "121"; any other character is rejected. */
export function parseRoundPicks(code: string | undefined): RoundWinner[] {
  if (!code) return [];
  if (!/^[12]+$/.test(code)) throw new UserError('Sélection de manches invalide, recommence.');
  return [...code].map((digit) => (digit === '1' ? 1 : 2));
}

export function encodeRoundPicks(picks: RoundWinner[]): string {
  return picks.join('');
}

/**
 * Score after the given rounds of a best-of-N series. Rejects picks that go on after the
 * series is decided, so a submitted score always satisfies the best-of rule.
 */
export function scoreFromRounds(bestOf: number, picks: RoundWinner[]): RoundScore {
  const winsNeeded = Math.ceil(bestOf / 2);
  let score1 = 0;
  let score2 = 0;
  for (const pick of picks) {
    if (score1 === winsNeeded || score2 === winsNeeded) throw new UserError('Le match est déjà décidé : valide ou recommence.');
    if (pick === 1) score1++;
    else score2++;
  }
  const winner = score1 === winsNeeded ? 1 : score2 === winsNeeded ? 2 : null;
  return { score1, score2, winsNeeded, winner };
}
