import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { matches, teams, tournamentEntries, tournaments, type Match, type MatchStage, type Team, type Tournament, type TournamentFormat } from '../db/schema.js';
import { parseCsv, toCsv, type CsvRow } from '../lib/csv.js';
import { UserError } from '../lib/errors.js';
import { audit } from './audit.js';
import { grantAward } from './awards.js';
import { assertLevel, Level, type Actor } from './permissions.js';
import { listEntries, listMatches, requireTournament, teamNames } from './tournaments.js';

/**
 * Portable tournament files. A snapshot references teams by name, so it can be read by a
 * human, edited in a spreadsheet, and imported back (same server or another one).
 */
export const TOURNAMENT_FILE_FORMAT = 'clutchify-tournament';

const FORMATS: TournamentFormat[] = ['single_elimination', 'double_elimination', 'round_robin', 'swiss', 'group_stage', 'groups_playoffs'];
const STAGES: MatchStage[] = ['main', 'upper', 'lower', 'grand_final', 'grand_final_reset', 'group', 'swiss', 'playoff'];
const STATUSES = ['registration', 'ongoing', 'completed', 'cancelled'] as const;
const MATCH_STATUSES = ['pending', 'ready', 'reported', 'completed', 'cancelled'] as const;

export interface SnapshotMatch {
  number: number;
  stage: MatchStage;
  round: number;
  position: number;
  group: number | null;
  bestOf: number;
  team1: string | null;
  team2: string | null;
  score1: number | null;
  score2: number | null;
  winner: string | null;
  forfeit: boolean;
  status: Match['status'];
  nextMatch: number | null;
  nextSlot: number | null;
  loserNextMatch: number | null;
  loserNextSlot: number | null;
  completedAt: string | null;
}

export interface TournamentSnapshot {
  format: typeof TOURNAMENT_FILE_FORMAT;
  version: 1;
  exportedAt: string;
  tournament: {
    id: string;
    name: string;
    game: string;
    format: TournamentFormat;
    status: Tournament['status'];
    maxTeams: number;
    bestOf: number;
    finalBestOf: number | null;
    minRosterSize: number;
    swissRounds: number | null;
    groupCount: number | null;
    advancePerGroup: number | null;
    description: string | null;
    winner: string | null;
    runnerUp: string | null;
    bracketTheme: string;
    bracketNeon: boolean;
  };
  teams: { name: string; tag: string | null; seed: number | null; group: number | null; status: string }[];
  matches: SnapshotMatch[];
}

// ─── Export ────────────────────────────────────────────────────────────────

export async function tournamentSnapshot(db: DbOrTx, guildId: string, tournamentId: string): Promise<TournamentSnapshot> {
  const t = await requireTournament(db, guildId, tournamentId);
  const entries = await listEntries(db, t.id, ['approved', 'pending', 'disqualified']);
  const ms = await listMatches(db, t.id);
  const names = await teamNames(db, [...ms.flatMap((m) => [m.team1Id, m.team2Id, m.winnerId]), t.winnerTeamId, t.runnerUpTeamId]);
  for (const e of entries) names.set(e.teamId, e.team);
  const n = (id: string | null | undefined) => (id ? (names.get(id)?.name ?? null) : null);
  const numberOf = new Map(ms.map((m) => [m.id, m.number]));
  return {
    format: TOURNAMENT_FILE_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    tournament: {
      id: t.id,
      name: t.name,
      game: t.game,
      format: t.format,
      status: t.status,
      maxTeams: t.maxTeams,
      bestOf: t.bestOf,
      finalBestOf: t.finalBestOf,
      minRosterSize: t.minRosterSize,
      swissRounds: t.swissRounds,
      groupCount: t.groupCount,
      advancePerGroup: t.advancePerGroup,
      description: t.description,
      winner: n(t.winnerTeamId),
      runnerUp: n(t.runnerUpTeamId),
      bracketTheme: t.bracketTheme,
      bracketNeon: t.bracketNeon,
    },
    teams: entries.map((e) => ({ name: e.team.name, tag: e.team.tag, seed: e.seed, group: e.groupIndex, status: e.status })),
    matches: ms.map((m) => ({
      number: m.number,
      stage: m.stage,
      round: m.round,
      position: m.position,
      group: m.groupIndex,
      bestOf: m.bestOf,
      team1: n(m.team1Id),
      team2: n(m.team2Id),
      score1: m.score1,
      score2: m.score2,
      winner: n(m.winnerId),
      forfeit: m.forfeit,
      status: m.status,
      nextMatch: m.nextMatchId ? (numberOf.get(m.nextMatchId) ?? null) : null,
      nextSlot: m.nextSlot,
      loserNextMatch: m.loserNextMatchId ? (numberOf.get(m.loserNextMatchId) ?? null) : null,
      loserNextSlot: m.loserNextSlot,
      completedAt: m.completedAt ? m.completedAt.toISOString() : null,
    })),
  };
}

export const TOURNAMENT_CSV_COLUMNS = [
  'tournament', 'game', 'format', 'tournament_status', 'best_of_default', 'match', 'stage', 'round', 'position', 'group', 'best_of',
  'team1', 'team2', 'score1', 'score2', 'winner', 'forfeit', 'status', 'next_match', 'next_slot', 'loser_next_match', 'loser_next_slot', 'completed_at',
];

/** One row per match (readable in Excel); tournament columns are repeated on each row. */
export function snapshotToCsv(s: TournamentSnapshot): string {
  const base = { tournament: s.tournament.name, game: s.tournament.game, format: s.tournament.format, tournament_status: s.tournament.status, best_of_default: s.tournament.bestOf };
  const rows = s.matches.length
    ? s.matches.map((m) => ({
        ...base,
        match: m.number,
        stage: m.stage,
        round: m.round,
        position: m.position,
        group: m.group === null ? '' : m.group + 1,
        best_of: m.bestOf,
        team1: m.team1,
        team2: m.team2,
        score1: m.score1,
        score2: m.score2,
        winner: m.winner,
        forfeit: m.forfeit ? 'oui' : '',
        status: m.status,
        next_match: m.nextMatch,
        next_slot: m.nextSlot,
        loser_next_match: m.loserNextMatch,
        loser_next_slot: m.loserNextSlot,
        completed_at: m.completedAt,
      }))
    : s.teams.map((t) => ({ ...base, team1: t.name })); // not started yet: one row per registered team
  return toCsv(TOURNAMENT_CSV_COLUMNS, rows);
}

// ─── Import / resume ───────────────────────────────────────────────────────

const int = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};
const text = (v: string | undefined): string | null => (v && v.trim() ? v.trim() : null);

/** Rebuilds a snapshot from a tournament CSV (as written by `snapshotToCsv`, possibly edited). */
export function snapshotFromCsv(input: string): TournamentSnapshot {
  const rows = parseCsv(input);
  if (rows.length === 0) throw new UserError('Le fichier CSV est vide.');
  const first = rows[0]!;
  const need = (r: CsvRow, k: string) => {
    if (!(k in r)) throw new UserError(`Colonne manquante dans le CSV : « ${k} ».`);
    return r[k]!;
  };
  const format = need(first, 'format') as TournamentFormat;
  if (!FORMATS.includes(format)) throw new UserError(`Format inconnu : « ${format} ».`);
  const matchRows = rows.filter((r) => int(r.match) !== null);
  const teamNamesSet = new Set<string>();
  for (const r of rows) for (const k of ['team1', 'team2']) if (text(r[k])) teamNamesSet.add(text(r[k])!);
  const ms: SnapshotMatch[] = matchRows.map((r, i) => {
    const stage = (text(r.stage) ?? 'main') as MatchStage;
    if (!STAGES.includes(stage)) throw new UserError(`Ligne ${i + 2} : étape inconnue « ${r.stage} ».`);
    const status = (text(r.status) ?? 'pending') as Match['status'];
    if (!MATCH_STATUSES.includes(status)) throw new UserError(`Ligne ${i + 2} : statut inconnu « ${r.status} ».`);
    const group = int(r.group);
    return {
      number: int(r.match)!,
      stage,
      round: int(r.round) ?? 1,
      position: int(r.position) ?? 0,
      group: group === null ? null : group - 1,
      bestOf: int(r.best_of) ?? int(first.best_of_default) ?? 1,
      team1: text(r.team1),
      team2: text(r.team2),
      score1: int(r.score1),
      score2: int(r.score2),
      winner: text(r.winner),
      forfeit: /^(oui|yes|true|1)$/i.test(r.forfeit ?? ''),
      status,
      nextMatch: int(r.next_match),
      nextSlot: int(r.next_slot),
      loserNextMatch: int(r.loser_next_match),
      loserNextSlot: int(r.loser_next_slot),
      completedAt: text(r.completed_at),
    };
  });
  const status = (text(first.tournament_status) ?? (ms.length ? 'ongoing' : 'registration')) as Tournament['status'];
  return {
    format: TOURNAMENT_FILE_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    tournament: {
      id: '',
      name: need(first, 'tournament'),
      game: need(first, 'game'),
      format,
      status: STATUSES.includes(status) ? status : 'ongoing',
      maxTeams: Math.max(2, teamNamesSet.size),
      bestOf: int(first.best_of_default) ?? 1,
      finalBestOf: null,
      minRosterSize: 1,
      swissRounds: null,
      groupCount: null,
      advancePerGroup: null,
      description: null,
      winner: null,
      runnerUp: null,
      bracketTheme: 'violet',
      bracketNeon: true,
    },
    teams: [...teamNamesSet].map((name) => ({ name, tag: null, seed: null, group: null, status: 'approved' })),
    matches: ms,
  };
}

/** Accepts a tournament JSON (snapshot) or CSV file. */
export function parseTournamentFile(content: string, filename: string): TournamentSnapshot {
  const trimmed = content.replace(/^﻿/, '').trimStart();
  if (filename.toLowerCase().endsWith('.json') || trimmed.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new UserError('JSON invalide : le fichier ne peut pas être lu.');
    }
    const s = data as Partial<TournamentSnapshot>;
    if (s.format !== TOURNAMENT_FILE_FORMAT || !s.tournament || !Array.isArray(s.matches) || !Array.isArray(s.teams)) {
      throw new UserError('Ce JSON n’est pas un export de tournoi Clutchify (`/tournament export`).');
    }
    if (!FORMATS.includes(s.tournament.format)) throw new UserError('Format de tournoi inconnu dans le fichier.');
    return s as TournamentSnapshot;
  }
  return snapshotFromCsv(content);
}

/** Finds a team by name on the server, or creates it (no members) for the import. */
async function teamByName(db: DbOrTx, actor: Actor, name: string, game: string, cache: Map<string, Team>, created: string[]): Promise<Team> {
  const key = name.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const [existing] = await db
    .select()
    .from(teams)
    .where(and(eq(teams.guildId, actor.guildId), isNull(teams.deletedAt), sql`lower(${teams.name}) = ${key}`));
  let team = existing;
  if (!team) {
    if (name.trim().length < 2 || name.trim().length > 40) throw new UserError(`Nom d’équipe invalide dans le fichier : « ${name} ».`);
    [team] = await db.insert(teams).values({ guildId: actor.guildId, name: name.trim(), game, createdBy: actor.userId }).returning();
    created.push(team!.name);
  }
  cache.set(key, team!);
  return team!;
}

export interface ImportResult {
  tournament: Tournament;
  createdTeams: string[];
  matches: number;
}

/**
 * Re-creates a tournament from a snapshot: settings, teams (matched by name, created when
 * missing), bracket links and results. Completed matches count in team statistics, exactly
 * like results entered live. Individual player stats are not rebuilt (no lineups in files).
 */
export async function importTournament(db: DbOrTx, actor: Actor, s: TournamentSnapshot): Promise<ImportResult> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs importent des tournois.');
  if (s.matches.length > 1000) throw new UserError('Fichier trop volumineux (1000 matchs maximum).');
  const numbers = new Set<number>();
  for (const m of s.matches) {
    if (numbers.has(m.number)) throw new UserError(`Le match n°${m.number} apparaît deux fois dans le fichier.`);
    numbers.add(m.number);
    for (const ref of [m.nextMatch, m.loserNextMatch]) if (ref !== null && !s.matches.some((x) => x.number === ref)) throw new UserError(`Le match n°${m.number} pointe vers un match n°${ref} absent du fichier.`);
    if (m.status === 'completed' && m.team1 && m.team2 && m.winner && ![m.team1, m.team2].map((x) => x.toLowerCase()).includes(m.winner.toLowerCase())) {
      throw new UserError(`Match n°${m.number} : le vainqueur « ${m.winner} » ne joue pas ce match.`);
    }
  }
  return db.transaction(async (tx) => {
    const cache = new Map<string, Team>();
    const created: string[] = [];
    const id = async (name: string | null) => (name ? (await teamByName(tx, actor, name, s.tournament.game, cache, created)).id : null);
    const groups = new Map<number, string[]>();
    const [t] = await tx
      .insert(tournaments)
      .values({
        guildId: actor.guildId,
        name: s.tournament.name.trim().slice(0, 60) || 'Tournoi importé',
        game: s.tournament.game.trim().slice(0, 40),
        format: s.tournament.format,
        status: s.tournament.status,
        maxTeams: Math.max(s.tournament.maxTeams, s.teams.length, 2),
        bestOf: s.tournament.bestOf,
        finalBestOf: s.tournament.finalBestOf,
        minRosterSize: s.tournament.minRosterSize,
        swissRounds: s.tournament.swissRounds,
        groupCount: s.tournament.groupCount,
        advancePerGroup: s.tournament.advancePerGroup,
        description: s.tournament.description,
        bracketTheme: s.tournament.bracketTheme ?? 'violet',
        bracketNeon: s.tournament.bracketNeon ?? true,
        createdBy: actor.userId,
        startedAt: s.tournament.status === 'registration' ? null : new Date(),
      })
      .returning();
    for (const [i, team] of s.teams.entries()) {
      const teamId = (await id(team.name))!;
      const status = (['approved', 'pending', 'disqualified'].includes(team.status) ? team.status : 'approved') as 'approved' | 'pending' | 'disqualified';
      await tx
        .insert(tournamentEntries)
        .values({ guildId: actor.guildId, tournamentId: t!.id, teamId, status, seed: team.seed ?? i + 1, groupIndex: team.group, registeredBy: actor.userId })
        .onConflictDoNothing();
      if (team.group !== null) groups.set(team.group, [...(groups.get(team.group) ?? []), teamId]);
    }
    // Matches: ids first, then links by match number.
    const idByNumber = new Map(s.matches.map((m) => [m.number, crypto.randomUUID()]));
    const rows = [];
    for (const m of s.matches) {
      const team1Id = await id(m.team1);
      const team2Id = await id(m.team2);
      const winnerId = m.winner ? await id(m.winner) : null;
      const completed = m.status === 'completed' && !!winnerId;
      if (m.group !== null && team1Id && !s.teams.some((x) => x.group !== null)) {
        for (const tid of [team1Id, team2Id]) if (tid && !(groups.get(m.group) ?? []).includes(tid)) groups.set(m.group, [...(groups.get(m.group) ?? []), tid]);
      }
      rows.push({
        id: idByNumber.get(m.number)!,
        guildId: actor.guildId,
        tournamentId: t!.id,
        kind: 'tournament' as const,
        game: t!.game,
        number: m.number,
        stage: m.stage,
        round: m.round,
        position: m.position,
        groupIndex: m.group,
        bestOf: m.bestOf,
        team1Id,
        team2Id,
        score1: completed ? m.score1 : null,
        score2: completed ? m.score2 : null,
        winnerId: completed ? winnerId : null,
        loserId: completed && team1Id && team2Id ? (winnerId === team1Id ? team2Id : team1Id) : null,
        forfeit: completed && m.forfeit,
        status: completed ? ('completed' as const) : m.status === 'completed' ? ('ready' as const) : m.status === 'reported' ? ('ready' as const) : m.status,
        nextMatchId: m.nextMatch !== null ? idByNumber.get(m.nextMatch)! : null,
        nextSlot: m.nextSlot,
        loserNextMatchId: m.loserNextMatch !== null ? idByNumber.get(m.loserNextMatch)! : null,
        loserNextSlot: m.loserNextSlot,
        validatedBy: completed ? actor.userId : null,
        completedAt: completed ? (m.completedAt ? new Date(m.completedAt) : new Date()) : null,
      });
    }
    // A match whose two teams are known but is still "pending" becomes playable.
    for (const r of rows) if (r.status === 'pending' && r.team1Id && r.team2Id) r.status = 'ready';
    if (rows.length) await tx.insert(matches).values(rows);

    // Format progress, derived from the matches themselves.
    const state: Record<string, unknown> = {};
    if (groups.size) state.groups = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, g]) => g);
    if (rows.some((r) => r.stage === 'playoff')) state.playoffs = true;
    const swiss = rows.filter((r) => r.stage === 'swiss');
    if (swiss.length) {
      state.currentRound = Math.max(...swiss.map((r) => r.round));
      state.swissRounds = s.tournament.swissRounds ?? state.currentRound;
    }
    const winnerId = s.tournament.winner ? await id(s.tournament.winner) : null;
    const runnerUpId = s.tournament.runnerUp ? await id(s.tournament.runnerUp) : null;
    const [updated] = await tx
      .update(tournaments)
      .set({ state, winnerTeamId: winnerId, runnerUpTeamId: runnerUpId, completedAt: s.tournament.status === 'completed' ? new Date() : null })
      .where(eq(tournaments.id, t!.id))
      .returning();
    if (s.tournament.status === 'completed' && winnerId) {
      await grantAward(tx, { guildId: actor.guildId, code: 'CHAMPION', teamId: winnerId, tournamentId: t!.id, dedupeKey: `CHAMPION:${t!.id}:team:${winnerId}` });
      if (runnerUpId) await grantAward(tx, { guildId: actor.guildId, code: 'FINALIST', teamId: runnerUpId, tournamentId: t!.id, dedupeKey: `FINALIST:${t!.id}:team:${runnerUpId}` });
    }
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.import', targetType: 'tournament', targetId: t!.id, data: { matches: rows.length, createdTeams: created } });
    return { tournament: updated!, createdTeams: created, matches: rows.length };
  });
}
