/**
 * File: round-score.test.ts
 * Description: Tests of the round-by-round score maths used by the round picker.
 * Responsibilities:
 * - Pick encoding / decoding.
 * - Running score, series winner and rejection of rounds after the series is decided.
 * - Points mode: state encoding, automatic and manual round wins, undo, button id length.
 */
import { describe, expect, it } from 'vitest';
import {
  addPoint,
  assertRoundScoresMatch,
  awardRound,
  encodePointsState,
  encodeRoundPicks,
  parsePointsState,
  parseRoundPicks,
  scoreFromPointsState,
  scoreFromRounds,
  undoRound,
  type PointsState,
} from '../src/services/roundScore.js';

describe('round picks encoding', () => {
  it('round-trips picks', () => {
    expect(parseRoundPicks('121')).toEqual([1, 2, 1]);
    expect(encodeRoundPicks([2, 2])).toBe('22');
  });

  it('treats an empty code as no rounds', () => {
    expect(parseRoundPicks('')).toEqual([]);
    expect(parseRoundPicks(undefined)).toEqual([]);
  });

  it('rejects anything but 1 and 2', () => {
    expect(() => parseRoundPicks('13')).toThrow();
    expect(() => parseRoundPicks('1a')).toThrow();
  });
});

describe('scoreFromRounds', () => {
  it('decides a Bo1 after one round', () => {
    expect(scoreFromRounds(1, [2])).toEqual({ score1: 0, score2: 1, winsNeeded: 1, winner: 2 });
  });

  it('keeps a Bo3 open at 1-1 and decides it at 2-1', () => {
    expect(scoreFromRounds(3, [1, 2]).winner).toBeNull();
    expect(scoreFromRounds(3, [1, 2, 1])).toEqual({ score1: 2, score2: 1, winsNeeded: 2, winner: 1 });
  });

  it('decides a Bo5 sweep at 3-0', () => {
    expect(scoreFromRounds(5, [2, 2, 2])).toMatchObject({ score1: 0, score2: 3, winner: 2 });
  });

  it('rejects rounds played after the series is decided', () => {
    expect(() => scoreFromRounds(3, [1, 1, 2])).toThrow();
  });

  it('starts at 0-0 with no winner', () => {
    expect(scoreFromRounds(3, [])).toEqual({ score1: 0, score2: 0, winsNeeded: 2, winner: null });
  });
});

describe('points mode', () => {
  const empty: PointsState = { rounds: [], current: [0, 0] };

  it('round-trips the state through the button code', () => {
    const state: PointsState = { rounds: [{ points1: 10, points2: 7, winner: 1 }, { points1: 8, points2: 10, winner: 2 }], current: [3, 2] };
    expect(encodePointsState(state)).toBe('10a7.8b10_3-2');
    expect(parsePointsState('10a7.8b10_3-2')).toEqual(state);
    expect(parsePointsState('_0-0')).toEqual(empty);
    expect(() => parsePointsState('10x7_0-0')).toThrow();
  });

  it('closes the round automatically at the target', () => {
    let state: PointsState = { rounds: [], current: [9, 4] };
    state = addPoint(state, 1, 1, 10);
    expect(state).toEqual({ rounds: [{ points1: 10, points2: 4, winner: 1 }], current: [0, 0] });
  });

  it('never goes below zero and lets a round be given by hand', () => {
    expect(addPoint(empty, 2, -1, 10).current).toEqual([0, 0]);
    const given = awardRound({ rounds: [], current: [6, 8] }, 1);
    expect(given.rounds[0]).toEqual({ points1: 6, points2: 8, winner: 1 });
  });

  it('reopens the last round on undo', () => {
    const state = undoRound({ rounds: [{ points1: 10, points2: 7, winner: 1 }], current: [0, 0] });
    expect(state).toEqual({ rounds: [], current: [10, 7] });
  });

  it('computes the series score from finished rounds', () => {
    const state: PointsState = { rounds: [{ points1: 10, points2: 7, winner: 1 }, { points1: 9, points2: 10, winner: 2 }, { points1: 10, points2: 2, winner: 1 }], current: [0, 0] };
    expect(scoreFromPointsState(3, state)).toMatchObject({ score1: 2, score2: 1, winner: 1 });
  });

  it('checks round details against the score', () => {
    const rounds = [{ points1: 10, points2: 7, winner: 1 as const }];
    expect(() => assertRoundScoresMatch(rounds, 1, 0)).not.toThrow();
    expect(() => assertRoundScoresMatch(rounds, 0, 1)).toThrow();
  });

  it('fits a Bo7 with two-digit points in a Discord button id', () => {
    const rounds = Array.from({ length: 7 }, (_, index) => ({ points1: 99, points2: 98, winner: (index % 2 ? 2 : 1) as 1 | 2 }));
    const id = `cf:rs:s:${'0'.repeat(36)}:${encodePointsState({ rounds, current: [99, 99] })}:p1`;
    expect(id.length).toBeLessThanOrEqual(100);
  });
});
