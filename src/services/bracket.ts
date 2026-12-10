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

/** Where a slot of a bracket node gets its team from. */
type SlotSource = { kind: 'team'; id: string } | { kind: 'empty' } | { kind: 'winner'; key: string } | { kind: 'loser'; key: string };

interface BracketNode {
  key: string;
  stage: MatchStage;
  round: number;
  position: number;
  source1: SlotSource;
  source2: SlotSource;
}

export function nextPow2(value: number): number {
  let power = 1;
  while (power < value) power *= 2;
  return power;
}

/** Standard seeding order: 1 v 16, 8 v 9, 4 v 13 … top seeds meet as late as possible. */
export function seedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const length = order.length * 2;
    order = order.flatMap((seed) => [seed, length + 1 - seed]);
  }
  return order;
}

/**
 * Turns the abstract node graph into real matches: resolves ghost matches (byes)
 * and wires `next` / `loserNext` pointers between surviving matches.
 */
function materialize(nodes: BracketNode[]): PlannedMatch[] {
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const memo = new Map<string, [SlotSource, SlotSource]>();

  const slots = (node: BracketNode): [SlotSource, SlotSource] => {
    let resolved = memo.get(node.key);
    if (!resolved) {
      resolved = [resolve(node.source1), resolve(node.source2)];
      memo.set(node.key, resolved);
    }
    return resolved;
  };
  const isReal = (node: BracketNode) => {
    const [first, second] = slots(node);
    return first.kind !== 'empty' && second.kind !== 'empty';
  };
  function resolve(source: SlotSource): SlotSource {
    if (source.kind === 'team' || source.kind === 'empty') return source;
    const node = byKey.get(source.key);
    if (!node) return { kind: 'empty' };
    const [first, second] = slots(node);
    if (source.kind === 'winner') {
      if (first.kind !== 'empty' && second.kind !== 'empty') return source;
      if (first.kind !== 'empty') return first;
      if (second.kind !== 'empty') return second;
      return { kind: 'empty' };
    }
    return isReal(node) ? source : { kind: 'empty' };
  }

  const real = nodes.filter(isReal);
  const planned = new Map<string, PlannedMatch>(
    real.map((node) => [
      node.key,
      { key: node.key, stage: node.stage, round: node.round, position: node.position, groupIndex: null, team1: null, team2: null, next: null, loserNext: null },
    ]),
  );
  for (const node of real) {
    const match = planned.get(node.key)!;
    slots(node).forEach((source, index) => {
      const slot = (index + 1) as Slot;
      if (source.kind === 'team') {
        if (slot === 1) match.team1 = source.id;
        else match.team2 = source.id;
      } else if (source.kind === 'winner') planned.get(source.key)!.next = { key: node.key, slot };
      else if (source.kind === 'loser') planned.get(source.key)!.loserNext = { key: node.key, slot };
    });
  }
  return [...planned.values()];
}

function upperBracketNodes(seeded: string[], stage: MatchStage, prefix: string): { nodes: BracketNode[]; rounds: number; size: number } {
  const size = Math.max(2, nextPow2(seeded.length));
  const order = seedOrder(size);
  const nodes: BracketNode[] = [];
  const rounds = Math.log2(size);
  for (let position = 0; position < size / 2; position++) {
    const team1 = seeded[order[2 * position]! - 1];
    const team2 = seeded[order[2 * position + 1]! - 1];
    nodes.push({
      key: `${prefix}1-${position}`,
      stage,
      round: 1,
      position,
      source1: team1 ? { kind: 'team', id: team1 } : { kind: 'empty' },
      source2: team2 ? { kind: 'team', id: team2 } : { kind: 'empty' },
    });
  }
  for (let round = 2; round <= rounds; round++) {
    const count = size / 2 ** round;
    for (let position = 0; position < count; position++) {
      nodes.push({
        key: `${prefix}${round}-${position}`,
        stage,
        round,
        position,
        source1: { kind: 'winner', key: `${prefix}${round - 1}-${2 * position}` },
        source2: { kind: 'winner', key: `${prefix}${round - 1}-${2 * position + 1}` },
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
  const { nodes, rounds: upperRounds, size } = upperBracketNodes(seeded, 'upper', 'U');
  const lower: BracketNode[] = [];
  if (upperRounds >= 2) {
    for (let position = 0; position < size / 4; position++) {
      lower.push({
        key: `L1-${position}`,
        stage: 'lower',
        round: 1,
        position,
        source1: { kind: 'loser', key: `U1-${2 * position}` },
        source2: { kind: 'loser', key: `U1-${2 * position + 1}` },
      });
    }
    for (let upperRound = 1; upperRound <= upperRounds - 1; upperRound++) {
      const count = size / 2 ** (upperRound + 1);
      for (let position = 0; position < count; position++) {
        // Drop-in order alternates to limit immediate rematches.
        const dropPosition = upperRound % 2 === 1 ? count - 1 - position : position;
        lower.push({
          key: `L${2 * upperRound}-${position}`,
          stage: 'lower',
          round: 2 * upperRound,
          position,
          source1: { kind: 'winner', key: `L${2 * upperRound - 1}-${position}` },
          source2: { kind: 'loser', key: `U${upperRound + 1}-${dropPosition}` },
        });
      }
      if (upperRound < upperRounds - 1) {
        const nextCount = size / 2 ** (upperRound + 2);
        for (let position = 0; position < nextCount; position++) {
          lower.push({
            key: `L${2 * upperRound + 1}-${position}`,
            stage: 'lower',
            round: 2 * upperRound + 1,
            position,
            source1: { kind: 'winner', key: `L${2 * upperRound}-${2 * position}` },
            source2: { kind: 'winner', key: `L${2 * upperRound}-${2 * position + 1}` },
          });
        }
      }
    }
  }
  const lowerFinal: SlotSource = upperRounds >= 2 ? { kind: 'winner', key: `L${2 * (upperRounds - 1)}-0` } : { kind: 'loser', key: 'U1-0' };
  const grandFinal: BracketNode = { key: 'GF', stage: 'grand_final', round: 1, position: 0, source1: { kind: 'winner', key: `U${upperRounds}-0` }, source2: lowerFinal };
  const planned = materialize([...nodes, ...lower, grandFinal]);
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
  const teamCount = list.length;
  const rounds: [string, string][][] = [];
  for (let round = 0; round < teamCount - 1; round++) {
    const pairs: [string, string][] = [];
    for (let index = 0; index < teamCount / 2; index++) {
      const home = list[index];
      const away = list[teamCount - 1 - index];
      if (home && away) pairs.push(round % 2 === 0 ? [home, away] : [away, home]);
    }
    rounds.push(pairs);
    // Rotate all but the first element.
    list.splice(1, 0, list.pop()!);
  }
  return rounds;
}

export function planRoundRobin(teamIds: string[], groupIndex = 0, stage: MatchStage = 'group'): PlannedMatch[] {
  assertTeams(teamIds);
  return roundRobinPairs(teamIds).flatMap((pairs, round) =>
    pairs.map(([team1, team2], position) => ({
      key: `G${groupIndex}-R${round + 1}-${position}`,
      stage,
      round: round + 1,
      position,
      groupIndex,
      team1,
      team2,
      next: null,
      loserNext: null,
    })),
  );
}

/** Snake seeding into groups: 1→A, 2→B, 3→B, 4→A … */
export function distributeGroups(seeded: string[], groupCount: number): string[][] {
  const groups: string[][] = Array.from({ length: groupCount }, () => []);
  seeded.forEach((id, index) => {
    const lap = Math.floor(index / groupCount);
    const position = index % groupCount;
    groups[lap % 2 === 0 ? position : groupCount - 1 - position]!.push(id);
  });
  return groups;
}

export function planGroups(seeded: string[], groupCount: number): { groups: string[][]; matches: PlannedMatch[] } {
  if (groupCount < 1) throw new Error('groupCount must be >= 1');
  if (seeded.length < groupCount * 2) throw new Error('Each group needs at least 2 teams');
  const groups = distributeGroups(seeded, groupCount);
  return { groups, matches: groups.flatMap((group, index) => planRoundRobin(group, index)) };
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
export function computeStandings(teamIds: string[], results: ResultLike[], options: { swiss?: boolean } = {}): Standing[] {
  const standings = new Map<string, Standing>(
    teamIds.map((id) => [id, { teamId: id, played: 0, wins: 0, losses: 0, scoreFor: 0, scoreAgainst: 0, diff: 0, points: 0, buchholz: 0, byes: 0, rank: 0 }]),
  );
  const opponents = new Map<string, string[]>(teamIds.map((id) => [id, []]));
  const headToHead = new Map<string, string>();
  for (const match of results) {
    if (match.status !== 'completed' || !match.winnerId) continue;
    if (match.team1Id && !match.team2Id) {
      const standing = standings.get(match.team1Id);
      if (standing) {
        standing.wins++;
        standing.byes++;
        standing.points += 3;
      }
      continue;
    }
    if (!match.team1Id || !match.team2Id) continue;
    const team1 = standings.get(match.team1Id);
    const team2 = standings.get(match.team2Id);
    if (!team1 || !team2) continue;
    team1.played++;
    team2.played++;
    const score1 = match.score1 ?? 0;
    const score2 = match.score2 ?? 0;
    team1.scoreFor += score1;
    team1.scoreAgainst += score2;
    team2.scoreFor += score2;
    team2.scoreAgainst += score1;
    const [winner, loser] = match.winnerId === match.team1Id ? [team1, team2] : [team2, team1];
    winner.wins++;
    winner.points += 3;
    loser.losses++;
    opponents.get(team1.teamId)!.push(team2.teamId);
    opponents.get(team2.teamId)!.push(team1.teamId);
    headToHead.set(`${winner.teamId}>${loser.teamId}`, winner.teamId);
  }
  for (const standing of standings.values()) {
    standing.diff = standing.scoreFor - standing.scoreAgainst;
    standing.buchholz = opponents.get(standing.teamId)!.reduce((sum, opponentId) => sum + (standings.get(opponentId)?.wins ?? 0), 0);
  }
  const seedIndex = new Map(teamIds.map((id, index) => [id, index]));
  const ranked = [...standings.values()].sort((first, second) => {
    if (second.wins !== first.wins) return second.wins - first.wins;
    if (options.swiss && second.buchholz !== first.buchholz) return second.buchholz - first.buchholz;
    if (second.diff !== first.diff) return second.diff - first.diff;
    if (headToHead.has(`${first.teamId}>${second.teamId}`)) return -1;
    if (headToHead.has(`${second.teamId}>${first.teamId}`)) return 1;
    return seedIndex.get(first.teamId)! - seedIndex.get(second.teamId)!;
  });
  ranked.forEach((standing, index) => (standing.rank = index + 1));
  return ranked;
}

// ─── Swiss ─────────────────────────────────────────────────────────────────

export function defaultSwissRounds(teamCount: number): number {
  return Math.max(1, Math.ceil(Math.log2(teamCount)));
}

const pairKey = (team1: string, team2: string) => (team1 < team2 ? `${team1}|${team2}` : `${team2}|${team1}`);

/**
 * Pairs the next swiss round. `ranked` is the current standing order (best first).
 * Avoids rematches when possible (backtracking); the bye goes to the lowest-ranked team
 * that has not had one yet.
 */
export function pairSwissRound(
  ranked: string[],
  history: { team1Id: string | null; team2Id: string | null }[],
): { pairs: [string, string][]; bye: string | null } {
  const played = new Set(history.filter((match) => match.team1Id && match.team2Id).map((match) => pairKey(match.team1Id!, match.team2Id!)));
  const hadBye = new Set(history.filter((match) => match.team1Id && !match.team2Id).map((match) => match.team1Id!));
  let pool = [...ranked];
  let bye: string | null = null;
  if (pool.length % 2 === 1) {
    const candidate = [...pool].reverse().find((teamId) => !hadBye.has(teamId)) ?? pool[pool.length - 1]!;
    bye = candidate;
    pool = pool.filter((teamId) => teamId !== candidate);
  }
  const attempt = (allowRematch: boolean): [string, string][] | null => {
    const pairs: [string, string][] = [];
    const solve = (rest: string[]): boolean => {
      if (rest.length === 0) return true;
      const [first, ...others] = rest;
      for (let index = 0; index < others.length; index++) {
        const opponent = others[index]!;
        if (!allowRematch && played.has(pairKey(first!, opponent))) continue;
        pairs.push([first!, opponent]);
        if (solve(others.filter((_, otherIndex) => otherIndex !== index))) return true;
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
  const planned: PlannedMatch[] = pairing.pairs.map(([team1, team2], position) => ({
    key: `S${round}-${position}`,
    stage: 'swiss',
    round,
    position,
    groupIndex: null,
    team1,
    team2,
    next: null,
    loserNext: null,
  }));
  if (pairing.bye) {
    planned.push({ key: `S${round}-bye`, stage: 'swiss', round, position: planned.length, groupIndex: null, team1: pairing.bye, team2: null, next: null, loserNext: null, bye: true });
  }
  return planned;
}

/** Seeds for playoffs from group standings: all group winners first, then runners-up… */
export function playoffSeeding(groupStandings: Standing[][], advancePerGroup: number): string[] {
  const seeds: string[] = [];
  for (let place = 0; place < advancePerGroup; place++) {
    for (const group of groupStandings) {
      const standing = group[place];
      if (standing) seeds.push(standing.teamId);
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
    (first, second) =>
      STAGE_ORDER[first.stage] - STAGE_ORDER[second.stage] ||
      first.round - second.round ||
      (first.groupIndex ?? 0) - (second.groupIndex ?? 0) ||
      first.position - second.position,
  );
}
