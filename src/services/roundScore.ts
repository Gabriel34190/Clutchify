/**
 * File: roundScore.ts
 * Description: Turns "who won each round" picks into a match score.
 * Responsibilities:
 * - Encode / decode round picks as a compact string ("121" = team 1, team 2, team 1).
 * - Compute the running score and tell when the series is decided (best-of-N).
 * - Points mode: rounds played to N points (+1 / -1, automatic or manual round win).
 * Pure functions: no database or Discord access, so the round picker stays stateless.
 */
import type { RoundPoints } from '../db/schema.js';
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

/* ---------- Points mode: every round is played to N points ---------- */

export const MAX_ROUND_POINTS = 99;
/** Above Bo7 the picker state (rounds + points) would not fit in a Discord button id. */
export const MAX_BEST_OF_WITH_POINTS = 7;

/** Picker state in points mode: finished rounds and the points of the round being played. */
export interface PointsState {
  rounds: RoundPoints[];
  current: [number, number];
}

/** Encodes "10a7.8b10_3-2": finished rounds (a = team 1 won, b = team 2 won), then the current round. */
export function encodePointsState(state: PointsState): string {
  const rounds = state.rounds.map((round) => `${round.points1}${round.winner === 1 ? 'a' : 'b'}${round.points2}`).join('.');
  return `${rounds}_${state.current[0]}-${state.current[1]}`;
}

export function parsePointsState(code: string | undefined): PointsState {
  if (!code) return { rounds: [], current: [0, 0] };
  const match = /^((?:\d{1,2}[ab]\d{1,2})(?:\.\d{1,2}[ab]\d{1,2})*)?_(\d{1,2})-(\d{1,2})$/.exec(code);
  if (!match) throw new UserError('Sélection de points invalide, recommence.');
  const rounds = match[1]
    ? match[1].split('.').map((part) => {
        const [, points1, side, points2] = /^(\d+)([ab])(\d+)$/.exec(part)!;
        return { points1: Number(points1), points2: Number(points2), winner: (side === 'a' ? 1 : 2) as RoundWinner };
      })
    : [];
  return { rounds, current: [Number(match[2]), Number(match[3])] };
}

/** Running score in rounds won, from the finished rounds. */
export function scoreFromPointsState(bestOf: number, state: PointsState): RoundScore {
  return scoreFromRounds(bestOf, state.rounds.map((round) => round.winner));
}

/**
 * Adds (or removes, with -1) a point in the current round. Reaching the round target closes the
 * round automatically for the team that scored.
 */
export function addPoint(state: PointsState, team: RoundWinner, delta: 1 | -1, target: number): PointsState {
  const current: [number, number] = [...state.current];
  const index = team - 1;
  current[index] = Math.min(MAX_ROUND_POINTS, Math.max(0, current[index]! + delta));
  if (delta === 1 && current[index]! >= target) return awardRound({ rounds: state.rounds, current }, team);
  return { rounds: state.rounds, current };
}

/** Closes the current round for `team` with the points scored so far (e.g. when time runs out). */
export function awardRound(state: PointsState, team: RoundWinner): PointsState {
  return { rounds: [...state.rounds, { points1: state.current[0], points2: state.current[1], winner: team }], current: [0, 0] };
}

/** Reopens the last finished round, or clears the current round if none is finished. */
export function undoRound(state: PointsState): PointsState {
  if (state.rounds.length === 0) return { rounds: [], current: [0, 0] };
  const last = state.rounds[state.rounds.length - 1]!;
  return { rounds: state.rounds.slice(0, -1), current: [last.points1, last.points2] };
}

/** Checks that round details agree with the score in rounds won. */
export function assertRoundScoresMatch(rounds: RoundPoints[], score1: number, score2: number): void {
  const wins1 = rounds.filter((round) => round.winner === 1).length;
  const wins2 = rounds.length - wins1;
  if (wins1 !== score1 || wins2 !== score2) throw new UserError('Le détail des manches ne correspond pas au score.');
  for (const round of rounds) {
    const valid = [round.points1, round.points2].every((points) => Number.isInteger(points) && points >= 0 && points <= MAX_ROUND_POINTS);
    if (!valid || (round.winner !== 1 && round.winner !== 2)) throw new UserError('Points de manche invalides.');
  }
}

/** "10-7, 8-10" for display. */
export function formatRoundScores(rounds: RoundPoints[] | null | undefined): string {
  return rounds?.length ? rounds.map((round) => `${round.points1}-${round.points2}`).join(', ') : '';
}
