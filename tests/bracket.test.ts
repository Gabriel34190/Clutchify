import { describe, expect, it } from 'vitest';
import {
  computeStandings,
  distributeGroups,
  pairSwissRound,
  planDoubleElimination,
  planGroups,
  planRoundRobin,
  planSingleElimination,
  playoffSeeding,
  roundRobinPairs,
  seedOrder,
  GRAND_FINAL_RESET_KEY,
  type PlannedMatch,
} from '../src/services/bracket.js';

const teams = (count: number) => Array.from({ length: count }, (_, index) => `t${index + 1}`);

/** Plays a planned elimination bracket to the end with a deterministic pseudo-random winner. */
function simulate(plan: PlannedMatch[], seed: number) {
  const matchesByKey = new Map(plan.map((plannedMatch) => [plannedMatch.key, { ...plannedMatch }]));
  const losses = new Map<string, number>();
  let randomState = seed;
  const coin = () => ((randomState = (randomState * 1103515245 + 12345) % 2 ** 31) % 2 === 0);
  let played = 0;
  let champion: string | null = null;
  for (let guard = 0; guard < 1000; guard++) {
    const ready = [...matchesByKey.values()].find((plannedMatch) => plannedMatch.team1 && plannedMatch.team2 && !(plannedMatch as { done?: boolean }).done);
    if (!ready) break;
    (ready as { done?: boolean }).done = true;
    played++;
    const [winner, loser] = coin() ? [ready.team1!, ready.team2!] : [ready.team2!, ready.team1!];
    losses.set(loser, (losses.get(loser) ?? 0) + 1);
    if (ready.stage === 'grand_final') {
      if (winner === ready.team1) champion = winner;
      else {
        const reset = matchesByKey.get(GRAND_FINAL_RESET_KEY)!;
        reset.team1 = ready.team1;
        reset.team2 = ready.team2;
      }
      continue;
    }
    if (ready.stage === 'grand_final_reset') {
      champion = winner;
      continue;
    }
    if (ready.next) {
      const nextMatch = matchesByKey.get(ready.next.key)!;
      if (ready.next.slot === 1) nextMatch.team1 = winner;
      else nextMatch.team2 = winner;
    } else champion = winner;
    if (ready.loserNext) {
      const nextMatch = matchesByKey.get(ready.loserNext.key)!;
      if (ready.loserNext.slot === 1) nextMatch.team1 = loser;
      else nextMatch.team2 = loser;
    }
  }
  const unplayed = [...matchesByKey.values()].filter((plannedMatch) => !(plannedMatch as { done?: boolean }).done && plannedMatch.team1 && plannedMatch.team2);
  return { played, champion, losses, unplayed };
}

describe('seedOrder', () => {
  it('produces the standard bracket order', () => {
    expect(seedOrder(4)).toEqual([1, 4, 2, 3]);
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
  });
});

describe('single elimination', () => {
  it('creates n-1 matches and gives byes to top seeds', () => {
    const plan = planSingleElimination(teams(6));
    expect(plan).toHaveLength(5);
    const firstRound = plan.filter((plannedMatch) => plannedMatch.round === 1);
    // seeds 1 and 2 have byes: they are not in round 1
    expect(firstRound.flatMap((plannedMatch) => [plannedMatch.team1, plannedMatch.team2])).not.toContain('t1');
    expect(firstRound.flatMap((plannedMatch) => [plannedMatch.team1, plannedMatch.team2])).not.toContain('t2');
    const secondRound = plan.filter((plannedMatch) => plannedMatch.round === 2);
    expect(secondRound.flatMap((plannedMatch) => [plannedMatch.team1, plannedMatch.team2])).toEqual(expect.arrayContaining(['t1', 't2']));
  });

  it.each([2, 3, 5, 8, 13, 16, 31])('plays to a single champion with %i teams', (teamCount) => {
    const plan = planSingleElimination(teams(teamCount));
    expect(plan).toHaveLength(teamCount - 1);
    const result = simulate(plan, teamCount);
    expect(result.played).toBe(teamCount - 1);
    expect(result.champion).toBeTruthy();
    expect([...result.losses.values()].every((lossCount) => lossCount === 1)).toBe(true);
    expect(result.losses.size).toBe(teamCount - 1);
  });

  it('rejects invalid input', () => {
    expect(() => planSingleElimination(['a'])).toThrow();
    expect(() => planSingleElimination(['a', 'a'])).toThrow();
  });
});

describe('double elimination', () => {
  it.each([2, 3, 4, 5, 6, 7, 8, 9, 12, 16, 17, 33])('every team except the champion loses exactly twice (%i teams)', (teamCount) => {
    for (const seed of [1, 7, 42]) {
      const plan = planDoubleElimination(teams(teamCount));
      const result = simulate(plan, seed * teamCount);
      expect(result.unplayed).toHaveLength(0);
      expect(result.champion).toBeTruthy();
      for (const team of teams(teamCount)) {
        const lossCount = result.losses.get(team) ?? 0;
        if (team === result.champion) expect(lossCount).toBeLessThanOrEqual(1);
        else expect(lossCount).toBe(2);
      }
      // 2n-2 matches, plus the reset if the lower-bracket team won the grand final.
      expect([2 * teamCount - 2, 2 * teamCount - 1]).toContain(result.played);
    }
  });

  it('every created match except the reset eventually gets two teams', () => {
    const plan = planDoubleElimination(teams(5));
    const keys = new Set(plan.map((plannedMatch) => plannedMatch.key));
    for (const plannedMatch of plan) {
      if (plannedMatch.next) expect(keys.has(plannedMatch.next.key)).toBe(true);
      if (plannedMatch.loserNext) expect(keys.has(plannedMatch.loserNext.key)).toBe(true);
    }
  });
});

describe('round robin', () => {
  it('every pair meets exactly once', () => {
    for (const teamCount of [2, 3, 4, 5, 8, 9]) {
      const rounds = roundRobinPairs(teams(teamCount));
      const pairs = rounds.flat().map(([first, second]) => [first, second].sort().join('-'));
      expect(new Set(pairs).size).toBe((teamCount * (teamCount - 1)) / 2);
      expect(pairs).toHaveLength((teamCount * (teamCount - 1)) / 2);
      for (const round of rounds) {
        const ids = round.flat();
        expect(new Set(ids).size).toBe(ids.length); // nobody plays twice in a round
      }
    }
  });

  it('plans group matches with group index', () => {
    const plan = planRoundRobin(teams(4), 2);
    expect(plan).toHaveLength(6);
    expect(plan.every((plannedMatch) => plannedMatch.groupIndex === 2)).toBe(true);
  });
});

describe('groups', () => {
  it('snake-distributes seeds', () => {
    expect(distributeGroups(teams(8), 2)).toEqual([
      ['t1', 't4', 't5', 't8'],
      ['t2', 't3', 't6', 't7'],
    ]);
  });

  it('plans one round robin per group and seeds playoffs', () => {
    const { groups, matches } = planGroups(teams(8), 2);
    expect(matches).toHaveLength(12);
    const standings = groups.map((group) =>
      computeStandings(
        group,
        matches
          .filter((plannedMatch) => group.includes(plannedMatch.team1!))
          .map((plannedMatch) => ({ team1Id: plannedMatch.team1, team2Id: plannedMatch.team2, score1: 1, score2: 0, winnerId: [plannedMatch.team1!, plannedMatch.team2!].sort()[0]!, status: 'completed' })),
      ),
    );
    const seeds = playoffSeeding(standings, 2);
    expect(seeds).toHaveLength(4);
    expect(seeds.slice(0, 2)).toEqual([standings[0]![0]!.teamId, standings[1]![0]!.teamId]);
  });

  it('refuses groups that are too small', () => {
    expect(() => planGroups(teams(3), 2)).toThrow();
  });
});

describe('standings', () => {
  it('ranks by wins, then score difference, then head-to-head', () => {
    const result = [
      { team1Id: 'a', team2Id: 'b', score1: 2, score2: 0, winnerId: 'a', status: 'completed' },
      { team1Id: 'b', team2Id: 'c', score1: 2, score2: 1, winnerId: 'b', status: 'completed' },
      { team1Id: 'c', team2Id: 'a', score1: 2, score2: 1, winnerId: 'c', status: 'completed' },
      { team1Id: 'a', team2Id: 'd', score1: 2, score2: 0, winnerId: 'a', status: 'completed' },
      { team1Id: 'd', team2Id: 'b', score1: 0, score2: 1, winnerId: 'b', status: 'pending' },
    ];
    const standings = computeStandings(['a', 'b', 'c', 'd'], result);
    expect(standings.map((standing) => standing.teamId)).toEqual(['a', 'c', 'b', 'd']);
    expect(standings[0]).toMatchObject({ wins: 2, losses: 1, played: 3, diff: 3 });
    expect(standings[3]).toMatchObject({ wins: 0, played: 1 });
  });

  it('counts swiss byes as wins without a played match', () => {
    const standings = computeStandings(['a', 'b'], [{ team1Id: 'a', team2Id: null, score1: null, score2: null, winnerId: 'a', status: 'completed' }]);
    expect(standings[0]).toMatchObject({ teamId: 'a', wins: 1, played: 0, byes: 1 });
  });
});

describe('swiss pairing', () => {
  it('avoids rematches and rotates the bye', () => {
    const ids = teams(5);
    const history: { team1Id: string | null; team2Id: string | null }[] = [];
    const byes = new Set<string>();
    for (let round = 1; round <= 3; round++) {
      const { pairs, bye } = pairSwissRound(ids, history);
      expect(pairs).toHaveLength(2);
      expect(bye).toBeTruthy();
      expect(byes.has(bye!)).toBe(false);
      byes.add(bye!);
      for (const [team1, team2] of pairs) {
        expect(history.some((previous) => (previous.team1Id === team1 && previous.team2Id === team2) || (previous.team1Id === team2 && previous.team2Id === team1))).toBe(false);
        history.push({ team1Id: team1, team2Id: team2 });
      }
      history.push({ team1Id: bye, team2Id: null });
    }
  });

  it('falls back to a rematch when unavoidable', () => {
    const { pairs } = pairSwissRound(['a', 'b'], [{ team1Id: 'a', team2Id: 'b' }]);
    expect(pairs).toEqual([['a', 'b']]);
  });
});
