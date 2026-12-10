import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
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

export async function tournamentSnapshot(db: DbOrTransaction, guildId: string, tournamentId: string): Promise<TournamentSnapshot> {
  const tournament = await requireTournament(db, guildId, tournamentId);
  const entries = await listEntries(db, tournament.id, ['approved', 'pending', 'disqualified']);
  const tournamentMatches = await listMatches(db, tournament.id);
  const names = await teamNames(db, [...tournamentMatches.flatMap((match) => [match.team1Id, match.team2Id, match.winnerId]), tournament.winnerTeamId, tournament.runnerUpTeamId]);
  for (const entry of entries) names.set(entry.teamId, entry.team);
  const nameOf = (id: string | null | undefined) => (id ? (names.get(id)?.name ?? null) : null);
  const numberOf = new Map(tournamentMatches.map((match) => [match.id, match.number]));
  return {
    format: TOURNAMENT_FILE_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    tournament: {
      id: tournament.id,
      name: tournament.name,
      game: tournament.game,
      format: tournament.format,
      status: tournament.status,
      maxTeams: tournament.maxTeams,
      bestOf: tournament.bestOf,
      finalBestOf: tournament.finalBestOf,
      minRosterSize: tournament.minRosterSize,
      swissRounds: tournament.swissRounds,
      groupCount: tournament.groupCount,
      advancePerGroup: tournament.advancePerGroup,
      description: tournament.description,
      winner: nameOf(tournament.winnerTeamId),
      runnerUp: nameOf(tournament.runnerUpTeamId),
      bracketTheme: tournament.bracketTheme,
      bracketNeon: tournament.bracketNeon,
    },
    teams: entries.map((entry) => ({ name: entry.team.name, tag: entry.team.tag, seed: entry.seed, group: entry.groupIndex, status: entry.status })),
    matches: tournamentMatches.map((match) => ({
      number: match.number,
      stage: match.stage,
      round: match.round,
      position: match.position,
      group: match.groupIndex,
      bestOf: match.bestOf,
      team1: nameOf(match.team1Id),
      team2: nameOf(match.team2Id),
      score1: match.score1,
      score2: match.score2,
      winner: nameOf(match.winnerId),
      forfeit: match.forfeit,
      status: match.status,
      nextMatch: match.nextMatchId ? (numberOf.get(match.nextMatchId) ?? null) : null,
      nextSlot: match.nextSlot,
      loserNextMatch: match.loserNextMatchId ? (numberOf.get(match.loserNextMatchId) ?? null) : null,
      loserNextSlot: match.loserNextSlot,
      completedAt: match.completedAt ? match.completedAt.toISOString() : null,
    })),
  };
}

export const TOURNAMENT_CSV_COLUMNS = [
  'tournament', 'game', 'format', 'tournament_status', 'best_of_default', 'match', 'stage', 'round', 'position', 'group', 'best_of',
  'team1', 'team2', 'score1', 'score2', 'winner', 'forfeit', 'status', 'next_match', 'next_slot', 'loser_next_match', 'loser_next_slot', 'completed_at',
];

/** One row per match (readable in Excel); tournament columns are repeated on each row. */
export function snapshotToCsv(snapshot: TournamentSnapshot): string {
  const base = { tournament: snapshot.tournament.name, game: snapshot.tournament.game, format: snapshot.tournament.format, tournament_status: snapshot.tournament.status, best_of_default: snapshot.tournament.bestOf };
  const rows = snapshot.matches.length
    ? snapshot.matches.map((match) => ({
        ...base,
        match: match.number,
        stage: match.stage,
        round: match.round,
        position: match.position,
        group: match.group === null ? '' : match.group + 1,
        best_of: match.bestOf,
        team1: match.team1,
        team2: match.team2,
        score1: match.score1,
        score2: match.score2,
        winner: match.winner,
        forfeit: match.forfeit ? 'oui' : '',
        status: match.status,
        next_match: match.nextMatch,
        next_slot: match.nextSlot,
        loser_next_match: match.loserNextMatch,
        loser_next_slot: match.loserNextSlot,
        completed_at: match.completedAt,
      }))
    : snapshot.teams.map((team) => ({ ...base, team1: team.name })); // not started yet: one row per registered team
  return toCsv(TOURNAMENT_CSV_COLUMNS, rows);
}

// ─── Import / resume ───────────────────────────────────────────────────────

const toInteger = (raw: string | undefined): number | null => {
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isInteger(value) ? value : null;
};
const toText = (raw: string | undefined): string | null => (raw && raw.trim() ? raw.trim() : null);

/** Rebuilds a snapshot from a tournament CSV (as written by `snapshotToCsv`, possibly edited). */
export function snapshotFromCsv(input: string): TournamentSnapshot {
  const rows = parseCsv(input);
  if (rows.length === 0) throw new UserError('Le fichier CSV est vide.');
  const first = rows[0]!;
  const need = (row: CsvRow, column: string) => {
    if (!(column in row)) throw new UserError(`Colonne manquante dans le CSV : « ${column} ».`);
    return row[column]!;
  };
  const format = need(first, 'format') as TournamentFormat;
  if (!FORMATS.includes(format)) throw new UserError(`Format inconnu : « ${format} ».`);
  const matchRows = rows.filter((row) => toInteger(row.match) !== null);
  const teamNamesSet = new Set<string>();
  for (const row of rows) for (const column of ['team1', 'team2']) if (toText(row[column])) teamNamesSet.add(toText(row[column])!);
  const snapshotMatches: SnapshotMatch[] = matchRows.map((row, index) => {
    const stage = (toText(row.stage) ?? 'main') as MatchStage;
    if (!STAGES.includes(stage)) throw new UserError(`Ligne ${index + 2} : étape inconnue « ${row.stage} ».`);
    const status = (toText(row.status) ?? 'pending') as Match['status'];
    if (!MATCH_STATUSES.includes(status)) throw new UserError(`Ligne ${index + 2} : statut inconnu « ${row.status} ».`);
    const group = toInteger(row.group);
    return {
      number: toInteger(row.match)!,
      stage,
      round: toInteger(row.round) ?? 1,
      position: toInteger(row.position) ?? 0,
      group: group === null ? null : group - 1,
      bestOf: toInteger(row.best_of) ?? toInteger(first.best_of_default) ?? 1,
      team1: toText(row.team1),
      team2: toText(row.team2),
      score1: toInteger(row.score1),
      score2: toInteger(row.score2),
      winner: toText(row.winner),
      forfeit: /^(oui|yes|true|1)$/i.test(row.forfeit ?? ''),
      status,
      nextMatch: toInteger(row.next_match),
      nextSlot: toInteger(row.next_slot),
      loserNextMatch: toInteger(row.loser_next_match),
      loserNextSlot: toInteger(row.loser_next_slot),
      completedAt: toText(row.completed_at),
    };
  });
  const status = (toText(first.tournament_status) ?? (snapshotMatches.length ? 'ongoing' : 'registration')) as Tournament['status'];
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
      bestOf: toInteger(first.best_of_default) ?? 1,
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
    matches: snapshotMatches,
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
    const snapshot = data as Partial<TournamentSnapshot>;
    if (snapshot.format !== TOURNAMENT_FILE_FORMAT || !snapshot.tournament || !Array.isArray(snapshot.matches) || !Array.isArray(snapshot.teams)) {
      throw new UserError('Ce JSON n’est pas un export de tournoi Clutchify (`/tournament export`).');
    }
    if (!FORMATS.includes(snapshot.tournament.format)) throw new UserError('Format de tournoi inconnu dans le fichier.');
    return snapshot as TournamentSnapshot;
  }
  return snapshotFromCsv(content);
}

/** Finds a team by name on the server, or creates it (no members) for the import. */
async function teamByName(db: DbOrTransaction, actor: Actor, name: string, game: string, cache: Map<string, Team>, created: string[]): Promise<Team> {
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
export async function importTournament(db: DbOrTransaction, actor: Actor, snapshot: TournamentSnapshot): Promise<ImportResult> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs importent des tournois.');
  if (snapshot.matches.length > 1000) throw new UserError('Fichier trop volumineux (1000 matchs maximum).');
  const numbers = new Set<number>();
  for (const match of snapshot.matches) {
    if (numbers.has(match.number)) throw new UserError(`Le match n°${match.number} apparaît deux fois dans le fichier.`);
    numbers.add(match.number);
    for (const reference of [match.nextMatch, match.loserNextMatch]) if (reference !== null && !snapshot.matches.some((other) => other.number === reference)) throw new UserError(`Le match n°${match.number} pointe vers un match n°${reference} absent du fichier.`);
    if (match.status === 'completed' && match.team1 && match.team2 && match.winner && ![match.team1, match.team2].map((name) => name.toLowerCase()).includes(match.winner.toLowerCase())) {
      throw new UserError(`Match n°${match.number} : le vainqueur « ${match.winner} » ne joue pas ce match.`);
    }
  }
  return db.transaction(async (transaction) => {
    const cache = new Map<string, Team>();
    const created: string[] = [];
    const teamIdOf = async (name: string | null) => (name ? (await teamByName(transaction, actor, name, snapshot.tournament.game, cache, created)).id : null);
    const groups = new Map<number, string[]>();
    const [tournament] = await transaction
      .insert(tournaments)
      .values({
        guildId: actor.guildId,
        name: snapshot.tournament.name.trim().slice(0, 60) || 'Tournoi importé',
        game: snapshot.tournament.game.trim().slice(0, 40),
        format: snapshot.tournament.format,
        status: snapshot.tournament.status,
        maxTeams: Math.max(snapshot.tournament.maxTeams, snapshot.teams.length, 2),
        bestOf: snapshot.tournament.bestOf,
        finalBestOf: snapshot.tournament.finalBestOf,
        minRosterSize: snapshot.tournament.minRosterSize,
        swissRounds: snapshot.tournament.swissRounds,
        groupCount: snapshot.tournament.groupCount,
        advancePerGroup: snapshot.tournament.advancePerGroup,
        description: snapshot.tournament.description,
        bracketTheme: snapshot.tournament.bracketTheme ?? 'violet',
        bracketNeon: snapshot.tournament.bracketNeon ?? true,
        createdBy: actor.userId,
        startedAt: snapshot.tournament.status === 'registration' ? null : new Date(),
      })
      .returning();
    for (const [index, team] of snapshot.teams.entries()) {
      const teamId = (await teamIdOf(team.name))!;
      const status = (['approved', 'pending', 'disqualified'].includes(team.status) ? team.status : 'approved') as 'approved' | 'pending' | 'disqualified';
      await transaction
        .insert(tournamentEntries)
        .values({ guildId: actor.guildId, tournamentId: tournament!.id, teamId, status, seed: team.seed ?? index + 1, groupIndex: team.group, registeredBy: actor.userId })
        .onConflictDoNothing();
      if (team.group !== null) groups.set(team.group, [...(groups.get(team.group) ?? []), teamId]);
    }
    // Matches: ids first, then links by match number.
    const idByNumber = new Map(snapshot.matches.map((match) => [match.number, crypto.randomUUID()]));
    const rows = [];
    for (const match of snapshot.matches) {
      const team1Id = await teamIdOf(match.team1);
      const team2Id = await teamIdOf(match.team2);
      const winnerId = match.winner ? await teamIdOf(match.winner) : null;
      const completed = match.status === 'completed' && !!winnerId;
      if (match.group !== null && team1Id && !snapshot.teams.some((team) => team.group !== null)) {
        for (const groupTeamId of [team1Id, team2Id]) if (groupTeamId && !(groups.get(match.group) ?? []).includes(groupTeamId)) groups.set(match.group, [...(groups.get(match.group) ?? []), groupTeamId]);
      }
      rows.push({
        id: idByNumber.get(match.number)!,
        guildId: actor.guildId,
        tournamentId: tournament!.id,
        kind: 'tournament' as const,
        game: tournament!.game,
        number: match.number,
        stage: match.stage,
        round: match.round,
        position: match.position,
        groupIndex: match.group,
        bestOf: match.bestOf,
        team1Id,
        team2Id,
        score1: completed ? match.score1 : null,
        score2: completed ? match.score2 : null,
        winnerId: completed ? winnerId : null,
        loserId: completed && team1Id && team2Id ? (winnerId === team1Id ? team2Id : team1Id) : null,
        forfeit: completed && match.forfeit,
        status: completed ? ('completed' as const) : match.status === 'completed' ? ('ready' as const) : match.status === 'reported' ? ('ready' as const) : match.status,
        nextMatchId: match.nextMatch !== null ? idByNumber.get(match.nextMatch)! : null,
        nextSlot: match.nextSlot,
        loserNextMatchId: match.loserNextMatch !== null ? idByNumber.get(match.loserNextMatch)! : null,
        loserNextSlot: match.loserNextSlot,
        validatedBy: completed ? actor.userId : null,
        completedAt: completed ? (match.completedAt ? new Date(match.completedAt) : new Date()) : null,
      });
    }
    // A match whose two teams are known but is still "pending" becomes playable.
    for (const row of rows) if (row.status === 'pending' && row.team1Id && row.team2Id) row.status = 'ready';
    if (rows.length) await transaction.insert(matches).values(rows);

    // Format progress, derived from the matches themselves.
    const state: Record<string, unknown> = {};
    if (groups.size) state.groups = [...groups.entries()].sort((first, second) => first[0] - second[0]).map(([, groupTeamIds]) => groupTeamIds);
    if (rows.some((row) => row.stage === 'playoff')) state.playoffs = true;
    const swiss = rows.filter((row) => row.stage === 'swiss');
    if (swiss.length) {
      state.currentRound = Math.max(...swiss.map((row) => row.round));
      state.swissRounds = snapshot.tournament.swissRounds ?? state.currentRound;
    }
    const winnerId = snapshot.tournament.winner ? await teamIdOf(snapshot.tournament.winner) : null;
    const runnerUpId = snapshot.tournament.runnerUp ? await teamIdOf(snapshot.tournament.runnerUp) : null;
    const [updated] = await transaction
      .update(tournaments)
      .set({ state, winnerTeamId: winnerId, runnerUpTeamId: runnerUpId, completedAt: snapshot.tournament.status === 'completed' ? new Date() : null })
      .where(eq(tournaments.id, tournament!.id))
      .returning();
    if (snapshot.tournament.status === 'completed' && winnerId) {
      await grantAward(transaction, { guildId: actor.guildId, code: 'CHAMPION', teamId: winnerId, tournamentId: tournament!.id, dedupeKey: `CHAMPION:${tournament!.id}:team:${winnerId}` });
      if (runnerUpId) await grantAward(transaction, { guildId: actor.guildId, code: 'FINALIST', teamId: runnerUpId, tournamentId: tournament!.id, dedupeKey: `FINALIST:${tournament!.id}:team:${runnerUpId}` });
    }
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.import', targetType: 'tournament', targetId: tournament!.id, data: { matches: rows.length, createdTeams: created } });
    return { tournament: updated!, createdTeams: created, matches: rows.length };
  });
}
