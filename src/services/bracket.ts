/**
 * Pure bracket engine: plans matches for every supported format and computes standings.
 * No database, no Discord: inputs are team ids (already seeded, best first), outputs are
 * plain match plans that the tournament service persists.
 *
 * Byes are resolved at planning time: a match that would only contain one team is not
 * created; the team is placed directly in the next round. Losers' bracket slots fed by
 * such ghost matches are removed the same way. At runtime every created match therefore
 * receives two real teams, and advancing is a simple pointer follow.
 */
import type { MatchStage } from '../db/schema.js';

export type Slot = 1 | 2;

export interface PlannedMatch {
  key: string;
  stage: MatchStage;
  round: number;
  position: number;
  groupIndex: number | null;
  team1: string | null;
  team2: string | null;
  next: { key: string; slot: Slot } | null;
  loserNext: { key: string; slot: Slot } | null;
  /** Swiss bye: team1 wins automatically, no opponent. */
  bye?: boolean;
}

type Src = { t: 'team'; id: string } | { t: 'empty' } | { t: 'w'; key: string } | { t: 'l'; key: string };

interface Node {
  key: string;
  stage: MatchStage;
  round: number;
  position: number;
  s1: Src;
  s2: Src;
}

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** Standard seeding order: 1 v 16, 8 v 9, 4 v 13 … top seeds meet as late as possible. */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const len = order.length * 2;
    order = order.flatMap((s) => [s, len + 1 - s]);
  }
  return order;
}

/**
 * Turns the abstract node graph into real matches: resolves ghost matches (byes)
 * and wires `next` / `loserNext` pointers between surviving matches.
 */
function materialize(nodes: Node[]): PlannedMatch[] {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const memo = new Map<string, [Src, Src]>();

  const slots = (n: Node): [Src, Src] => {
    let r = memo.get(n.key);
    if (!r) {
      r = [resolve(n.s1), resolve(n.s2)];
      memo.set(n.key, r);
    }
    return r;
  };
  const isReal = (n: Node) => {
    const [a, b] = slots(n);
    return a.t !== 'empty' && b.t !== 'empty';
  };
  function resolve(src: Src): Src {
    if (src.t === 'team' || src.t === 'empty') return src;
    const n = byKey.get(src.key);
    if (!n) return { t: 'empty' };
    const [a, b] = slots(n);
    if (src.t === 'w') {
      if (a.t !== 'empty' && b.t !== 'empty') return src;
      if (a.t !== 'empty') return a;
      if (b.t !== 'empty') return b;
      return { t: 'empty' };
    }
    return isReal(n) ? src : { t: 'empty' };
  }

  const real = nodes.filter(isReal);
  const out = new Map<string, PlannedMatch>(
    real.map((n) => [
      n.key,
      { key: n.key, stage: n.stage, round: n.round, position: n.position, groupIndex: null, team1: null, team2: null, next: null, loserNext: null },
    ]),
  );
  for (const n of real) {
    const m = out.get(n.key)!;
    slots(n).forEach((src, i) => {
      const slot = (i + 1) as Slot;
      if (src.t === 'team') {
        if (slot === 1) m.team1 = src.id;
        else m.team2 = src.id;
      } else if (src.t === 'w') out.get(src.key)!.next = { key: n.key, slot };
      else if (src.t === 'l') out.get(src.key)!.loserNext = { key: n.key, slot };
    });
  }
  return [...out.values()];
}

function upperBracketNodes(seeded: string[], stage: MatchStage, prefix: string): { nodes: Node[]; rounds: number; size: number } {
  const size = Math.max(2, nextPow2(seeded.length));
  const order = seedOrder(size);
  const nodes: Node[] = [];
  const rounds = Math.log2(size);
  for (let p = 0; p < size / 2; p++) {
    const a = seeded[order[2 * p]! - 1];
    const b = seeded[order[2 * p + 1]! - 1];
    nodes.push({
      key: `${prefix}1-${p}`,
      stage,
      round: 1,
      position: p,
      s1: a ? { t: 'team', id: a } : { t: 'empty' },
      s2: b ? { t: 'team', id: b } : { t: 'empty' },
    });
  }
  for (let r = 2; r <= rounds; r++) {
    const count = size / 2 ** r;
    for (let p = 0; p < count; p++) {
      nodes.push({
        key: `${prefix}${r}-${p}`,
        stage,
        round: r,
        position: p,
        s1: { t: 'w', key: `${prefix}${r - 1}-${2 * p}` },
        s2: { t: 'w', key: `${prefix}${r - 1}-${2 * p + 1}` },
      });
    }
  }
  return { nodes, rounds, size };
}

function assertTeams(seeded: string[], min = 2): void {
  if (seeded.length < min) throw new Error(`At least ${min} teams are required`);
  if (new Set(seeded).size !== seeded.length) throw new Error('Duplicate team in seeding');
}

export function planSingleElimination(seeded: string[], stage: MatchStage = 'main'): PlannedMatch[] {
  assertTeams(seeded);
  return materialize(upperBracketNodes(seeded, stage, stage === 'playoff' ? 'P' : 'M').nodes);
}

export const GRAND_FINAL_RESET_KEY = 'GFR';

export function planDoubleElimination(seeded: string[]): PlannedMatch[] {
  assertTeams(seeded);
  const { nodes, rounds: k, size } = upperBracketNodes(seeded, 'upper', 'U');
  const lower: Node[] = [];
  if (k >= 2) {
    for (let p = 0; p < size / 4; p++) {
      lower.push({ key: `L1-${p}`, stage: 'lower', round: 1, position: p, s1: { t: 'l', key: `U1-${2 * p}` }, s2: { t: 'l', key: `U1-${2 * p + 1}` } });
    }
    for (let j = 1; j <= k - 1; j++) {
      const count = size / 2 ** (j + 1);
      for (let p = 0; p < count; p++) {
        // Drop-in order alternates to limit immediate rematches.
        const dropPos = j % 2 === 1 ? count - 1 - p : p;
        lower.push({
          key: `L${2 * j}-${p}`,
          stage: 'lower',
          round: 2 * j,
          position: p,
          s1: { t: 'w', key: `L${2 * j - 1}-${p}` },
          s2: { t: 'l', key: `U${j + 1}-${dropPos}` },
        });
      }
      if (j < k - 1) {
        const c2 = size / 2 ** (j + 2);
        for (let p = 0; p < c2; p++) {
          lower.push({
            key: `L${2 * j + 1}-${p}`,
            stage: 'lower',
            round: 2 * j + 1,
            position: p,
            s1: { t: 'w', key: `L${2 * j}-${2 * p}` },
            s2: { t: 'w', key: `L${2 * j}-${2 * p + 1}` },
          });
        }
      }
    }
  }
  const lowerFinal: Src = k >= 2 ? { t: 'w', key: `L${2 * (k - 1)}-0` } : { t: 'l', key: 'U1-0' };
  const gf: Node = { key: 'GF', stage: 'grand_final', round: 1, position: 0, s1: { t: 'w', key: `U${k}-0` }, s2: lowerFinal };
  const planned = materialize([...nodes, ...lower, gf]);
  // The reset match only gets teams if the lower-bracket team wins the grand final.
  planned.push({
    key: GRAND_FINAL_RESET_KEY,
    stage: 'grand_final_reset',
    round: 2,
    position: 0,
    groupIndex: null,
    team1: null,
    team2: null,
    next: null,
    loserNext: null,
  });
  return planned;
}

/** Circle method. Returns rounds of [teamA, teamB] pairs (byes skipped). */
export function roundRobinPairs(teamIds: string[]): [string, string][][] {
  const list: (string | null)[] = [...teamIds];
  if (list.length % 2 === 1) list.push(null);
  const n = list.length;
  const rounds: [string, string][][] = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs: [string, string][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i];
      const b = list[n - 1 - i];
      if (a && b) pairs.push(r % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    // Rotate all but the first element.
    list.splice(1, 0, list.pop()!);
  }
  return rounds;
}

export function planRoundRobin(teamIds: string[], groupIndex = 0, stage: MatchStage = 'group'): PlannedMatch[] {
  assertTeams(teamIds);
  return roundRobinPairs(teamIds).flatMap((pairs, r) =>
    pairs.map(([a, b], p) => ({
      key: `G${groupIndex}-R${r + 1}-${p}`,
      stage,
      round: r + 1,
      position: p,
      groupIndex,
      team1: a,
      team2: b,
      next: null,
      loserNext: null,
    })),
  );
}

/** Snake seeding into groups: 1→A, 2→B, 3→B, 4→A … */
export function distributeGroups(seeded: string[], groupCount: number): string[][] {
  const groups: string[][] = Array.from({ length: groupCount }, () => []);
  seeded.forEach((id, i) => {
    const lap = Math.floor(i / groupCount);
    const pos = i % groupCount;
    groups[lap % 2 === 0 ? pos : groupCount - 1 - pos]!.push(id);
  });
  return groups;
}

export function planGroups(seeded: string[], groupCount: number): { groups: string[][]; matches: PlannedMatch[] } {
  if (groupCount < 1) throw new Error('groupCount must be >= 1');
  if (seeded.length < groupCount * 2) throw new Error('Each group needs at least 2 teams');
  const groups = distributeGroups(seeded, groupCount);
  return { groups, matches: groups.flatMap((g, i) => planRoundRobin(g, i)) };
}

// ─── Standings ─────────────────────────────────────────────────────────────

export interface ResultLike {
  team1Id: string | null;
  team2Id: string | null;
  score1: number | null;
  score2: number | null;
  winnerId: string | null;
  groupIndex?: number | null;
  status: string;
}

export interface Standing {
  teamId: string;
  played: number;
  wins: number;
  losses: number;
  scoreFor: number;
  scoreAgainst: number;
  diff: number;
  points: number;
  buchholz: number;
  byes: number;
  rank: number;
}

/**
 * Standings from completed results. Order: wins, Buchholz (swiss only), score difference,
 * head-to-head between two tied teams, then initial seed.
 */
export function computeStandings(teamIds: string[], results: ResultLike[], opts: { swiss?: boolean } = {}): Standing[] {
  const s = new Map<string, Standing>(
    teamIds.map((id) => [id, { teamId: id, played: 0, wins: 0, losses: 0, scoreFor: 0, scoreAgainst: 0, diff: 0, points: 0, buchholz: 0, byes: 0, rank: 0 }]),
  );
  const opponents = new Map<string, string[]>(teamIds.map((id) => [id, []]));
  const h2h = new Map<string, string>();
  for (const m of results) {
    if (m.status !== 'completed' || !m.winnerId) continue;
    if (m.team1Id && !m.team2Id) {
      const st = s.get(m.team1Id);
      if (st) {
        st.wins++;
        st.byes++;
        st.points += 3;
      }
      continue;
    }
    if (!m.team1Id || !m.team2Id) continue;
    const a = s.get(m.team1Id);
    const b = s.get(m.team2Id);
    if (!a || !b) continue;
    a.played++;
    b.played++;
    const s1 = m.score1 ?? 0;
    const s2 = m.score2 ?? 0;
    a.scoreFor += s1;
    a.scoreAgainst += s2;
    b.scoreFor += s2;
    b.scoreAgainst += s1;
    const [w, l] = m.winnerId === m.team1Id ? [a, b] : [b, a];
    w.wins++;
    w.points += 3;
    l.losses++;
    opponents.get(a.teamId)!.push(b.teamId);
    opponents.get(b.teamId)!.push(a.teamId);
    h2h.set(`${w.teamId}>${l.teamId}`, w.teamId);
  }
  for (const st of s.values()) {
    st.diff = st.scoreFor - st.scoreAgainst;
    st.buchholz = opponents.get(st.teamId)!.reduce((sum, o) => sum + (s.get(o)?.wins ?? 0), 0);
  }
  const seedIdx = new Map(teamIds.map((id, i) => [id, i]));
  const ranked = [...s.values()].sort((x, y) => {
    if (y.wins !== x.wins) return y.wins - x.wins;
    if (opts.swiss && y.buchholz !== x.buchholz) return y.buchholz - x.buchholz;
    if (y.diff !== x.diff) return y.diff - x.diff;
    if (h2h.has(`${x.teamId}>${y.teamId}`)) return -1;
    if (h2h.has(`${y.teamId}>${x.teamId}`)) return 1;
    return seedIdx.get(x.teamId)! - seedIdx.get(y.teamId)!;
  });
  ranked.forEach((st, i) => (st.rank = i + 1));
  return ranked;
}

// ─── Swiss ─────────────────────────────────────────────────────────────────

export function defaultSwissRounds(teamCount: number): number {
  return Math.max(1, Math.ceil(Math.log2(teamCount)));
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Pairs the next swiss round. `ranked` is the current standing order (best first).
 * Avoids rematches when possible (backtracking); the bye goes to the lowest-ranked team
 * that has not had one yet.
 */
export function pairSwissRound(
  ranked: string[],
  history: { team1Id: string | null; team2Id: string | null }[],
): { pairs: [string, string][]; bye: string | null } {
  const played = new Set(history.filter((h) => h.team1Id && h.team2Id).map((h) => pairKey(h.team1Id!, h.team2Id!)));
  const hadBye = new Set(history.filter((h) => h.team1Id && !h.team2Id).map((h) => h.team1Id!));
  let pool = [...ranked];
  let bye: string | null = null;
  if (pool.length % 2 === 1) {
    const candidate = [...pool].reverse().find((t) => !hadBye.has(t)) ?? pool[pool.length - 1]!;
    bye = candidate;
    pool = pool.filter((t) => t !== candidate);
  }
  const attempt = (allowRematch: boolean): [string, string][] | null => {
    const pairs: [string, string][] = [];
    const solve = (rest: string[]): boolean => {
      if (rest.length === 0) return true;
      const [first, ...others] = rest;
      for (let i = 0; i < others.length; i++) {
        const opp = others[i]!;
        if (!allowRematch && played.has(pairKey(first!, opp))) continue;
        pairs.push([first!, opp]);
        if (solve(others.filter((_, j) => j !== i))) return true;
        pairs.pop();
      }
      return false;
    };
    return solve(pool) ? pairs : null;
  };
  const pairs = attempt(false) ?? attempt(true)!;
  return { pairs, bye };
}

export function planSwissRound(round: number, pairing: { pairs: [string, string][]; bye: string | null }): PlannedMatch[] {
  const out: PlannedMatch[] = pairing.pairs.map(([a, b], p) => ({
    key: `S${round}-${p}`,
    stage: 'swiss',
    round,
    position: p,
    groupIndex: null,
    team1: a,
    team2: b,
    next: null,
    loserNext: null,
  }));
  if (pairing.bye) {
    out.push({ key: `S${round}-bye`, stage: 'swiss', round, position: out.length, groupIndex: null, team1: pairing.bye, team2: null, next: null, loserNext: null, bye: true });
  }
  return out;
}

/** Seeds for playoffs from group standings: all group winners first, then runners-up… */
export function playoffSeeding(groupStandings: Standing[][], advancePerGroup: number): string[] {
  const seeds: string[] = [];
  for (let place = 0; place < advancePerGroup; place++) {
    for (const g of groupStandings) {
      const st = g[place];
      if (st) seeds.push(st.teamId);
    }
  }
  return seeds;
}

const STAGE_ORDER: Record<MatchStage, number> = {
  group: 0,
  swiss: 1,
  main: 2,
  upper: 3,
  lower: 4,
  playoff: 5,
  grand_final: 6,
  grand_final_reset: 7,
};

/** Display order used to assign match numbers (#1, #2 …). */
export function sortPlanned<T extends { stage: MatchStage; round: number; groupIndex: number | null; position: number }>(list: T[]): T[] {
  return [...list].sort(
    (a, b) =>
      STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] ||
      a.round - b.round ||
      (a.groupIndex ?? 0) - (b.groupIndex ?? 0) ||
      a.position - b.position,
  );
}
