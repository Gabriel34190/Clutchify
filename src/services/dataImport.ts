import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import { teams, type MemberRole, type Team } from '../db/schema.js';
import { parseCsv, toCsv, type CsvRow } from '../lib/csv.js';
import { isAppError, UserError } from '../lib/errors.js';
import { audit } from './audit.js';
import { assertLevel, Level, type Actor } from './permissions.js';
import { getActiveMemberships, getOrCreatePlayer, updatePlayer } from './players.js';
import { addMember, changeMemberRole, setCaptain } from './teams.js';
import { recordStandaloneMatch } from './tournaments.js';

/**
 * Bulk import of player profiles and match history from CSV or JSON (array of objects with
 * the same keys as the CSV columns). Every row is applied independently: a bad row is
 * reported and skipped, the others go through. Only data given in the file is written.
 */

export const MAX_IMPORT_ROWS = 500;

export const PLAYERS_COLUMNS = ['discord_id', 'competitive_name', 'team', 'role', 'game', 'position', 'country', 'bio'];
export const MATCHES_COLUMNS = ['date', 'team1', 'team2', 'score1', 'score2', 'best_of', 'kind', 'game'];

export interface ImportReport {
  ok: number;
  errors: { line: number; message: string }[];
  createdTeams: string[];
}

/** Reads rows from a CSV or JSON file (keys lower-cased). */
export function readRows(content: string, filename: string): CsvRow[] {
  const trimmed = content.replace(/^﻿/, '').trimStart();
  let rows: CsvRow[];
  if (filename.toLowerCase().endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new UserError('JSON invalide : le fichier ne peut pas être lu.');
    }
    const list = Array.isArray(data) ? data : (data as { rows?: unknown }).rows;
    if (!Array.isArray(list)) throw new UserError('Le JSON doit être une liste d’objets (ou `{ "rows": [...] }`).');
    rows = list.map((item) => Object.fromEntries(Object.entries((item ?? {}) as Record<string, unknown>).map(([key, value]) => [key.trim().toLowerCase(), value === null || value === undefined ? '' : String(value).trim()])));
  } else rows = parseCsv(content);
  if (rows.length === 0) throw new UserError('Le fichier ne contient aucune ligne.');
  if (rows.length > MAX_IMPORT_ROWS) throw new UserError(`Trop de lignes (${rows.length}) : ${MAX_IMPORT_ROWS} maximum par import.`);
  return rows;
}

const ROLE_ALIASES: Record<string, MemberRole> = {
  captain: 'captain', capitaine: 'captain', cap: 'captain',
  player: 'player', joueur: 'player', titulaire: 'player',
  substitute: 'substitute', sub: 'substitute', remplacant: 'substitute', remplaçant: 'substitute',
  coach: 'coach', manager: 'manager', staff: 'staff',
};

async function findOrCreateTeam(db: DbOrTransaction, actor: Actor, name: string, game: string | null, cache: Map<string, Team>, created: string[]): Promise<Team> {
  const key = name.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const [existing] = await db
    .select()
    .from(teams)
    .where(and(eq(teams.guildId, actor.guildId), isNull(teams.deletedAt), sql`lower(${teams.name}) = ${key}`));
  let team = existing;
  if (!team) {
    if (!game) throw new UserError(`L’équipe « ${name} » n’existe pas : ajoute la colonne \`game\` pour la créer.`);
    if (name.trim().length < 2 || name.trim().length > 40) throw new UserError(`Nom d’équipe invalide : « ${name} ».`);
    [team] = await db.insert(teams).values({ guildId: actor.guildId, name: name.trim(), game: game.trim().slice(0, 40), createdBy: actor.userId }).returning();
    created.push(team!.name);
  }
  cache.set(key, team!);
  return team!;
}

const message = (error: unknown) => (isAppError(error) ? error.message : 'erreur inattendue');

/**
 * Players: creates or updates each profile, then (if `team` is given) puts the player in
 * that team with the given role. Columns: discord_id, competitive_name, team, role, game,
 * position, country, bio.
 */
export async function importPlayers(db: DbOrTransaction, actor: Actor, rows: CsvRow[]): Promise<ImportReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs importent des joueurs.');
  const report: ImportReport = { ok: 0, errors: [], createdTeams: [] };
  const cache = new Map<string, Team>();
  for (const [index, row] of rows.entries()) {
    const line = index + 2;
    try {
      const userId = (row.discord_id ?? row.user_id ?? '').replace(/[<@!>]/g, '');
      if (!/^\d{15,22}$/.test(userId)) throw new UserError('`discord_id` manquant ou invalide (identifiant Discord numérique).');
      const name = row.competitive_name || row.pseudo || row.name;
      if (!name) throw new UserError('`competitive_name` manquant.');
      await getOrCreatePlayer(db, actor.guildId, userId, name);
      await updatePlayer(db, actor, userId, {
        competitiveName: name,
        ...(row.position !== undefined ? { position: row.position || null } : {}),
        ...(row.country ? { nationality: row.country } : {}),
        ...(row.bio !== undefined ? { bio: row.bio || null } : {}),
        ...(row.game ? { mainGame: row.game } : {}),
      });
      if (row.team) {
        const role = ROLE_ALIASES[(row.role || 'player').toLowerCase()];
        if (!role) throw new UserError(`Rôle inconnu « ${row.role} » (captain, player, substitute, coach, manager, staff).`);
        const team = await findOrCreateTeam(db, actor, row.team, row.game || null, cache, report.createdTeams);
        const player = await getOrCreatePlayer(db, actor.guildId, userId, name);
        const inTeam = (await getActiveMemberships(db, actor.guildId, player.id)).find((membership) => membership.team.id === team.id);
        if (role === 'captain') {
          if (inTeam?.role !== 'captain') await setCaptain(db, actor, team.id, userId);
        } else if (inTeam) {
          if (inTeam.role !== role) await changeMemberRole(db, actor, team.id, userId, role);
        } else await addMember(db, actor, team.id, userId, role);
      }
      report.ok++;
    } catch (error) {
      report.errors.push({ line, message: message(error) });
    }
  }
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'import.players', data: { ok: report.ok, errors: report.errors.length } });
  return report;
}

/** Accepts 2026-12-10, 10/12/2026, optionally followed by a time. */
export function parseImportDate(input: string | undefined): Date | null {
  if (!input) return null;
  const text = input.trim();
  const frenchDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(text);
  const date = frenchDate ? new Date(Number(frenchDate[3]), Number(frenchDate[2]) - 1, Number(frenchDate[1]), Number(frenchDate[4] ?? 12), Number(frenchDate[5] ?? 0)) : new Date(text);
  if (Number.isNaN(date.getTime())) throw new UserError(`Date illisible « ${input} » (formats : 2026-12-10 ou 10/12/2026).`);
  if (date.getTime() > Date.now() + 86_400_000) throw new UserError('Date dans le futur : seuls les matchs déjà joués s’importent.');
  return date;
}

/**
 * Match history: each row is a match already played (scrim or friendly by default). Results
 * count in team W/L like any recorded match. Columns: date, team1, team2, score1, score2,
 * best_of, kind (scrim | friendly), game (needed only to create a missing team).
 */
export async function importMatches(db: DbOrTransaction, actor: Actor, rows: CsvRow[]): Promise<ImportReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs importent un historique de matchs.');
  const report: ImportReport = { ok: 0, errors: [], createdTeams: [] };
  const cache = new Map<string, Team>();
  for (const [index, row] of rows.entries()) {
    const line = index + 2;
    try {
      if (!row.team1 || !row.team2) throw new UserError('`team1` et `team2` sont obligatoires.');
      const score1 = Number(row.score1);
      const score2 = Number(row.score2);
      if (!Number.isInteger(score1) || !Number.isInteger(score2)) throw new UserError('`score1` et `score2` doivent être des nombres entiers.');
      const team1 = await findOrCreateTeam(db, actor, row.team1, row.game || null, cache, report.createdTeams);
      const team2 = await findOrCreateTeam(db, actor, row.team2, row.game || team1.game, cache, report.createdTeams);
      const kind = /^scrim$/i.test(row.kind ?? '') ? 'scrim' : 'friendly';
      const bestOf = row.best_of ? Number(row.best_of) : Math.max(1, 2 * Math.max(score1, score2) - 1);
      await recordStandaloneMatch(db, actor, { team1Id: team1.id, team2Id: team2.id, score1, score2, kind, bestOf, playedAt: parseImportDate(row.date) });
      report.ok++;
    } catch (error) {
      report.errors.push({ line, message: message(error) });
    }
  }
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'import.matches', data: { ok: report.ok, errors: report.errors.length } });
  return report;
}

/** Empty files with the expected columns, to fill in a spreadsheet. */
export function importTemplate(kind: 'players' | 'matches'): string {
  return kind === 'players'
    ? toCsv(PLAYERS_COLUMNS, [{ discord_id: '123456789012345678', competitive_name: 'Zyro', team: 'Little Gigantes', role: 'captain', game: 'Valorant', position: 'Duelist', country: 'FR', bio: '' }])
    : toCsv(MATCHES_COLUMNS, [{ date: '2026-11-28', team1: 'Little Gigantes', team2: 'Night Owls', score1: 2, score2: 1, best_of: 3, kind: 'scrim', game: 'Valorant' }]);
}
