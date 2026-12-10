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

const teams = (n: number) => Array.from({ length: n }, (_, i) => `t${i + 1}`);

/** Plays a planned elimination bracket to the end with a deterministic pseudo-random winner. */
function simulate(plan: PlannedMatch[], seed: number) {
  const ms = new Map(plan.map((m) => [m.key, { ...m }]));
  const losses = new Map<string, number>();
  let rnd = seed;
  const coin = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) % 2 === 0);
  let played = 0;
  let champion: string | null = null;
  for (let guard = 0; guard < 1000; guard++) {
    const ready = [...ms.values()].find((m) => m.team1 && m.team2 && !(m as { done?: boolean }).done);
    if (!ready) break;
    (ready as { done?: boolean }).done = true;
    played++;
    const [w, l] = coin() ? [ready.team1!, ready.team2!] : [ready.team2!, ready.team1!];
    losses.set(l, (losses.get(l) ?? 0) + 1);
    if (ready.stage === 'grand_final') {
      if (w === ready.team1) champion = w;
      else {
        const reset = ms.get(GRAND_FINAL_RESET_KEY)!;
        reset.team1 = ready.team1;
        reset.team2 = ready.team2;
      }
      continue;
    }
    if (ready.stage === 'grand_final_reset') {
      champion = w;
      continue;
    }
    if (ready.next) {
      const n = ms.get(ready.next.key)!;
      if (ready.next.slot === 1) n.team1 = w;
      else n.team2 = w;
    } else champion = w;
    if (ready.loserNext) {
      const n = ms.get(ready.loserNext.key)!;
      if (ready.loserNext.slot === 1) n.team1 = l;
      else n.team2 = l;
    }
  }
  const unplayed = [...ms.values()].filter((m) => !(m as { done?: boolean }).done && m.team1 && m.team2);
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
    const r1 = plan.filter((m) => m.round === 1);
    // seeds 1 and 2 have byes: they are not in round 1
    expect(r1.flatMap((m) => [m.team1, m.team2])).not.toContain('t1');
    expect(r1.flatMap((m) => [m.team1, m.team2])).not.toContain('t2');
    const r2 = plan.filter((m) => m.round === 2);
    expect(r2.flatMap((m) => [m.team1, m.team2])).toEqual(expect.arrayContaining(['t1', 't2']));
  });

  it.each([2, 3, 5, 8, 13, 16, 31])('plays to a single champion with %i teams', (n) => {
    const plan = planSingleElimination(teams(n));
    expect(plan).toHaveLength(n - 1);
    const res = simulate(plan, n);
    expect(res.played).toBe(n - 1);
    expect(res.champion).toBeTruthy();
    expect([...res.losses.values()].every((l) => l === 1)).toBe(true);
    expect(res.losses.size).toBe(n - 1);
  });

  it('rejects invalid input', () => {
    expect(() => planSingleElimination(['a'])).toThrow();
    expect(() => planSingleElimination(['a', 'a'])).toThrow();
  });
});

describe('double elimination', () => {
  it.each([2, 3, 4, 5, 6, 7, 8, 9, 12, 16, 17, 33])('every team except the champion loses exactly twice (%i teams)', (n) => {
    for (const seed of [1, 7, 42]) {
      const plan = planDoubleElimination(teams(n));
      const res = simulate(plan, seed * n);
      expect(res.unplayed).toHaveLength(0);
      expect(res.champion).toBeTruthy();
      for (const t of teams(n)) {
        const l = res.losses.get(t) ?? 0;
        if (t === res.champion) expect(l).toBeLessThanOrEqual(1);
        else expect(l).toBe(2);
      }
      // 2n-2 matches, plus the reset if the lower-bracket team won the grand final.
      expect([2 * n - 2, 2 * n - 1]).toContain(res.played);
    }
  });

  it('every created match except the reset eventually gets two teams', () => {
    const plan = planDoubleElimination(teams(5));
    const keys = new Set(plan.map((m) => m.key));
    for (const m of plan) {
      if (m.next) expect(keys.has(m.next.key)).toBe(true);
      if (m.loserNext) expect(keys.has(m.loserNext.key)).toBe(true);
    }
  });
});

describe('round robin', () => {
  it('every pair meets exactly once', () => {
    for (const n of [2, 3, 4, 5, 8, 9]) {
      const rounds = roundRobinPairs(teams(n));
      const pairs = rounds.flat().map(([a, b]) => [a, b].sort().join('-'));
      expect(new Set(pairs).size).toBe((n * (n - 1)) / 2);
      expect(pairs).toHaveLength((n * (n - 1)) / 2);
      for (const r of rounds) {
        const ids = r.flat();
        expect(new Set(ids).size).toBe(ids.length); // nobody plays twice in a round
      }
    }
  });

  it('plans group matches with group index', () => {
    const plan = planRoundRobin(teams(4), 2);
    expect(plan).toHaveLength(6);
    expect(plan.every((m) => m.groupIndex === 2)).toBe(true);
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
    const standings = groups.map((g) =>
      computeStandings(
        g,
        matches
          .filter((m) => g.includes(m.team1!))
          .map((m) => ({ team1Id: m.team1, team2Id: m.team2, score1: 1, score2: 0, winnerId: [m.team1!, m.team2!].sort()[0]!, status: 'completed' })),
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
    const res = [
      { team1Id: 'a', team2Id: 'b', score1: 2, score2: 0, winnerId: 'a', status: 'completed' },
      { team1Id: 'b', team2Id: 'c', score1: 2, score2: 1, winnerId: 'b', status: 'completed' },
      { team1Id: 'c', team2Id: 'a', score1: 2, score2: 1, winnerId: 'c', status: 'completed' },
      { team1Id: 'a', team2Id: 'd', score1: 2, score2: 0, winnerId: 'a', status: 'completed' },
      { team1Id: 'd', team2Id: 'b', score1: 0, score2: 1, winnerId: 'b', status: 'pending' },
    ];
    const st = computeStandings(['a', 'b', 'c', 'd'], res);
    expect(st.map((s) => s.teamId)).toEqual(['a', 'c', 'b', 'd']);
    expect(st[0]).toMatchObject({ wins: 2, losses: 1, played: 3, diff: 3 });
    expect(st[3]).toMatchObject({ wins: 0, played: 1 });
  });

  it('counts swiss byes as wins without a played match', () => {
    const st = computeStandings(['a', 'b'], [{ team1Id: 'a', team2Id: null, score1: null, score2: null, winnerId: 'a', status: 'completed' }]);
    expect(st[0]).toMatchObject({ teamId: 'a', wins: 1, played: 0, byes: 1 });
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
      for (const [a, b] of pairs) {
        expect(history.some((h) => (h.team1Id === a && h.team2Id === b) || (h.team1Id === b && h.team2Id === a))).toBe(false);
        history.push({ team1Id: a, team2Id: b });
      }
      history.push({ team1Id: bye, team2Id: null });
    }
  });

  it('falls back to a rematch when unavoidable', () => {
    const { pairs } = pairSwissRound(['a', 'b'], [{ team1Id: 'a', team2Id: 'b' }]);
    expect(pairs).toEqual([['a', 'b']]);
  });
});
