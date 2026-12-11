/**
 * File: round-score.test.ts
 * Description: Tests of the round-by-round score maths used by the round picker.
 * Responsibilities:
 * - Pick encoding / decoding.
 * - Running score, series winner and rejection of rounds after the series is decided.
 */
import { describe, expect, it } from 'vitest';
import { encodeRoundPicks, parseRoundPicks, scoreFromRounds } from '../src/services/roundScore.js';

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
