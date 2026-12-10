import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../db/client.js';
import {
  awards,
  matches,
  matchParticipants,
  teamMembers,
  teams,
  tournamentEntries,
  tournaments,
  guilds,
  type Award,
  type Match,
  type NewMatch,
  type Team,
  type Tournament,
  type TournamentEntry,
  type TournamentFormat,
} from '../db/schema.js';
import { ConflictError, isUniqueViolation, NotFoundError, PermissionError, UserError } from '../lib/errors.js';
import { intInRange, optionalText, requireText, resolveGame } from '../lib/validation.js';
import { BRACKET_THEMES, DEFAULT_BRACKET_THEME } from '../cards/bracketThemes.js';
import { audit } from './audit.js';
import { teamStats } from './stats.js';
import { evaluateMatchAwards, grantAward, revokeMatchAwards } from './awards.js';
import {
  computeStandings,
  defaultSwissRounds,
  GRAND_FINAL_RESET_KEY,
  pairSwissRound,
  planDoubleElimination,
  planGroups,
  planRoundRobin,
  planSingleElimination,
  planSwissRound,
  playoffSeeding,
  sortPlanned,
  type PlannedMatch,
  type Standing,
} from './bracket.js';
import { assertCanManageTeam, assertLevel, isOrganizer, Level, type Actor } from './permissions.js';
import { getPlayerByUser } from './players.js';
import { requireTeam, rolesInTeam } from './teams.js';

export const FORMAT_LABELS: Record<TournamentFormat, string> = {
  single_elimination: 'Élimination directe',
  double_elimination: 'Double élimination',
  round_robin: 'Round Robin (championnat)',
  swiss: 'Système suisse',
  group_stage: 'Phase de groupes',
  groups_playoffs: 'Groupes + Playoffs',
};

export const MAX_TEAMS_LIMIT = 128;

// ─── Queries ───────────────────────────────────────────────────────────────

export async function getTournament(db: DbOrTx, guildId: string, id: string): Promise<Tournament | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const [row] = await db.select().from(tournaments).where(and(eq(tournaments.guildId, guildId), eq(tournaments.id, id)));
  return row;
}

export async function findTournament(db: DbOrTx, guildId: string, idOrName: string): Promise<Tournament> {
  const byId = await getTournament(db, guildId, idOrName);
  if (byId) return byId;
  // Short id: the first 8 characters shown on tournament cards.
  if (/^[0-9a-f]{8}$/i.test(idOrName.trim())) {
    const [short] = await db
      .select()
      .from(tournaments)
      .where(and(eq(tournaments.guildId, guildId), sql`${tournaments.id}::text like ${`${idOrName.trim().toLowerCase()}%`}`))
      .limit(2);
    if (short) return short;
  }
  const rows = await db
    .select()
    .from(tournaments)
    .where(and(eq(tournaments.guildId, guildId), sql`lower(${tournaments.name}) = lower(${idOrName.trim()})`))
    .orderBy(sql`${tournaments.createdAt} desc`)
    .limit(1);
  if (!rows[0]) throw new NotFoundError(`Tournoi introuvable : « ${idOrName} ».`);
  return rows[0];
}

export async function searchTournaments(db: DbOrTx, guildId: string, query: string, opts: { activeOnly?: boolean } = {}) {
  const q = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const conds = [eq(tournaments.guildId, guildId), ilike(tournaments.name, q)];
  if (opts.activeOnly) conds.push(inArray(tournaments.status, ['registration', 'ongoing']));
  return db.select().from(tournaments).where(and(...conds)).orderBy(sql`${tournaments.createdAt} desc`).limit(25);
}

export async function listTournaments(db: DbOrTx, guildId: string, statuses?: Tournament['status'][]) {
  const conds = [eq(tournaments.guildId, guildId)];
  if (statuses?.length) conds.push(inArray(tournaments.status, statuses));
  return db.select().from(tournaments).where(and(...conds)).orderBy(sql`${tournaments.createdAt} desc`).limit(25);
}

export interface EntryWithTeam extends TournamentEntry {
  team: Team;
}

export async function listEntries(db: DbOrTx, tournamentId: string, statuses?: TournamentEntry['status'][]): Promise<EntryWithTeam[]> {
  const conds = [eq(tournamentEntries.tournamentId, tournamentId)];
  if (statuses?.length) conds.push(inArray(tournamentEntries.status, statuses));
  const rows = await db
    .select({ entry: tournamentEntries, team: teams })
    .from(tournamentEntries)
    .innerJoin(teams, eq(teams.id, tournamentEntries.teamId))
    .where(and(...conds))
    .orderBy(sql`${tournamentEntries.seed} asc nulls last`, asc(tournamentEntries.createdAt));
  return rows.map((r) => ({ ...r.entry, team: r.team }));
}

export async function listMatches(db: DbOrTx, tournamentId: string): Promise<Match[]> {
  return db.select().from(matches).where(eq(matches.tournamentId, tournamentId)).orderBy(asc(matches.number));
}

export async function getMatchByNumber(db: DbOrTx, tournamentId: string, number: number): Promise<Match> {
  const [m] = await db.select().from(matches).where(and(eq(matches.tournamentId, tournamentId), eq(matches.number, number)));
  if (!m) throw new NotFoundError(`Match #${number} introuvable dans ce tournoi.`);
  return m;
}

export async function getMatch(db: DbOrTx, guildId: string, matchId: string): Promise<Match> {
  if (!/^[0-9a-f-]{36}$/i.test(matchId)) throw new NotFoundError('Match introuvable.');
  const [m] = await db.select().from(matches).where(and(eq(matches.guildId, guildId), eq(matches.id, matchId)));
  if (!m) throw new NotFoundError('Match introuvable.');
  return m;
}

// ─── Creation & registration ───────────────────────────────────────────────

export interface TournamentInput {
  name: string;
  game: string;
  format: TournamentFormat;
  maxTeams: number;
  description?: string | null;
  requirements?: string | null;
  bestOf?: number;
  finalBestOf?: number | null;
  minRosterSize?: number;
  swissRounds?: number | null;
  groupCount?: number | null;
  advancePerGroup?: number | null;
  startsAt?: Date | null;
  logoMediaId?: string | null;
  bannerMediaId?: string | null;
  bracketTheme?: string | null;
  bracketColor?: number | null;
  bracketNeon?: boolean | null;
  bracketBgMediaId?: string | null;
}

function validateTheme(id: string): string {
  if (!BRACKET_THEMES.some((t) => t.id === id)) throw new UserError(`Thème inconnu. Thèmes : ${BRACKET_THEMES.map((t) => t.label).join(', ')}.`);
  return id;
}

function validateBestOf(v: number, field: string): number {
  intInRange(v, field, 1, 9);
  if (v % 2 === 0) throw new UserError(`${field} : doit être impair (Bo1, Bo3, Bo5…), les égalités ne sont pas gérées.`);
  return v;
}

export async function createTournament(db: DbOrTx, actor: Actor, input: TournamentInput): Promise<Tournament> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent créer des tournois.');
  const [g] = await db.select({ games: guilds.games }).from(guilds).where(eq(guilds.id, actor.guildId));
  const maxTeams = intInRange(input.maxTeams, 'Nombre maximal d’équipes', 2, MAX_TEAMS_LIMIT);
  const values: typeof tournaments.$inferInsert = {
    guildId: actor.guildId,
    name: requireText(input.name, 'Nom du tournoi', { min: 3, max: 60 }),
    game: resolveGame(input.game, g?.games ?? []),
    format: input.format,
    maxTeams,
    description: optionalText(input.description, 'Description', 1000),
    requirements: optionalText(input.requirements, 'Conditions de participation', 500),
    bestOf: validateBestOf(input.bestOf ?? 1, 'Format des matchs'),
    finalBestOf: input.finalBestOf ? validateBestOf(input.finalBestOf, 'Format de la finale') : null,
    minRosterSize: intInRange(input.minRosterSize ?? 1, 'Effectif minimum', 1, 20),
    startsAt: input.startsAt ?? null,
    logoMediaId: input.logoMediaId ?? null,
    bannerMediaId: input.bannerMediaId ?? null,
    bracketTheme: validateTheme(input.bracketTheme ?? DEFAULT_BRACKET_THEME.id),
    bracketColor: input.bracketColor ?? null,
    bracketNeon: input.bracketNeon ?? true,
    bracketBgMediaId: input.bracketBgMediaId ?? null,
    createdBy: actor.userId,
  };
  if (input.format === 'swiss') {
    values.swissRounds = input.swissRounds ? intInRange(input.swissRounds, 'Nombre de rondes', 1, 15) : null;
  }
  if (input.format === 'group_stage' || input.format === 'groups_playoffs') {
    const groups = intInRange(input.groupCount ?? 2, 'Nombre de groupes', 1, 16);
    if (groups * 2 > maxTeams) throw new UserError('Chaque groupe doit pouvoir accueillir au moins 2 équipes.');
    values.groupCount = groups;
    if (input.format === 'groups_playoffs') {
      const adv = intInRange(input.advancePerGroup ?? 2, 'Qualifiés par groupe', 1, 8);
      if (groups * adv < 2) throw new UserError('Il faut au moins 2 équipes qualifiées pour les playoffs.');
      values.advancePerGroup = adv;
    }
  }
  const [row] = await db.insert(tournaments).values(values).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.create', targetType: 'tournament', targetId: row!.id, data: { name: row!.name, format: row!.format } });
  return row!;
}

async function rosterSize(db: DbOrTx, teamId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), inArray(teamMembers.role, ['captain', 'player', 'substitute'])));
  return r?.n ?? 0;
}

/**
 * Registers a team. Captains/managers register their own team (pending validation);
 * organizers' registrations are approved immediately. Double registration is blocked
 * by a unique index.
 */
export async function registerTeam(db: DbOrTx, actor: Actor, tournamentId: string, teamId: string): Promise<EntryWithTeam> {
  const t = await requireTournament(db, actor.guildId, tournamentId);
  const team = await requireTeam(db, actor.guildId, teamId);
  assertCanManageTeam(actor, await rolesInTeam(db, actor.guildId, team.id, actor.userId));
  if (t.status !== 'registration') throw new UserError('Les inscriptions de ce tournoi sont fermées.');
  if (team.game.toLowerCase() !== t.game.toLowerCase()) throw new UserError(`Ce tournoi se joue sur **${t.game}**, pas sur ${team.game}.`);
  const size = await rosterSize(db, team.id);
  if (size < t.minRosterSize) throw new UserError(`Effectif insuffisant : ${size} joueur(s), ${t.minRosterSize} requis.`);
  const autoApprove = isOrganizer(actor);
  return db.transaction(async (tx) => {
    await tx.select({ id: tournaments.id }).from(tournaments).where(eq(tournaments.id, t.id)).for('update');
    const [existing] = await tx.select().from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, t.id), eq(tournamentEntries.teamId, team.id)));
    if (existing && ['pending', 'approved'].includes(existing.status)) throw new ConflictError(`**${team.name}** est déjà inscrite à ce tournoi.`);
    if (existing && ['rejected', 'disqualified'].includes(existing.status) && !isOrganizer(actor)) {
      throw new PermissionError('Cette inscription a été refusée par les organisateurs.');
    }
    const [c] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(tournamentEntries)
      .where(and(eq(tournamentEntries.tournamentId, t.id), inArray(tournamentEntries.status, ['pending', 'approved'])));
    if ((c?.n ?? 0) >= t.maxTeams) throw new ConflictError('Le tournoi est complet.');
    const status = autoApprove ? 'approved' : 'pending';
    let entry: TournamentEntry;
    try {
      if (existing) {
        [entry] = (await tx.update(tournamentEntries).set({ status, registeredBy: actor.userId, createdAt: new Date() }).where(eq(tournamentEntries.id, existing.id)).returning()) as [TournamentEntry];
      } else {
        [entry] = (await tx.insert(tournamentEntries).values({ guildId: actor.guildId, tournamentId: t.id, teamId: team.id, status, registeredBy: actor.userId }).returning()) as [TournamentEntry];
      }
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictError(`**${team.name}** est déjà inscrite à ce tournoi.`);
      throw e;
    }
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.register', targetType: 'tournament', targetId: t.id, data: { team: team.id, status } });
    return { ...entry, team };
  });
}

export async function withdrawTeam(db: DbOrTx, actor: Actor, tournamentId: string, teamId: string): Promise<void> {
  const t = await requireTournament(db, actor.guildId, tournamentId);
  const team = await requireTeam(db, actor.guildId, teamId);
  assertCanManageTeam(actor, await rolesInTeam(db, actor.guildId, team.id, actor.userId));
  if (t.status !== 'registration') throw new UserError('Le tournoi a commencé : un organisateur doit déclarer un forfait ou une disqualification.');
  const res = await db
    .update(tournamentEntries)
    .set({ status: 'withdrawn' })
    .where(and(eq(tournamentEntries.tournamentId, t.id), eq(tournamentEntries.teamId, team.id), inArray(tournamentEntries.status, ['pending', 'approved'])))
    .returning();
  if (res.length === 0) throw new NotFoundError(`**${team.name}** n’est pas inscrite à ce tournoi.`);
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.withdraw', targetType: 'tournament', targetId: t.id, data: { team: team.id } });
}

export async function reviewEntry(db: DbOrTx, actor: Actor, entryId: number, approve: boolean): Promise<EntryWithTeam> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs valident les inscriptions.');
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ entry: tournamentEntries, team: teams, tournament: tournaments })
      .from(tournamentEntries)
      .innerJoin(teams, eq(teams.id, tournamentEntries.teamId))
      .innerJoin(tournaments, eq(tournaments.id, tournamentEntries.tournamentId))
      .where(and(eq(tournamentEntries.id, entryId), eq(tournamentEntries.guildId, actor.guildId)))
      .for('update', { of: tournamentEntries });
    if (!row) throw new NotFoundError('Inscription introuvable.');
    if (row.tournament.status !== 'registration') throw new UserError('Les inscriptions de ce tournoi sont closes.');
    if (row.entry.status !== 'pending') throw new ConflictError('Cette inscription a déjà été traitée.');
    if (approve) {
      const [c] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(tournamentEntries)
        .where(and(eq(tournamentEntries.tournamentId, row.tournament.id), eq(tournamentEntries.status, 'approved')));
      if ((c?.n ?? 0) >= row.tournament.maxTeams) throw new ConflictError('Le tournoi est complet.');
    }
    const [entry] = await tx.update(tournamentEntries).set({ status: approve ? 'approved' : 'rejected' }).where(eq(tournamentEntries.id, entryId)).returning();
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: approve ? 'tournament.entry_approve' : 'tournament.entry_reject', targetType: 'tournament', targetId: row.tournament.id, data: { team: row.team.id } });
    return { ...entry!, team: row.team };
  });
}

export interface BracketStyleInput {
  theme?: string | null;
  /** `null` resets to the theme colour; `undefined` keeps the current one. */
  color?: number | null;
  neon?: boolean | null;
  /** `null` removes the background; `undefined` keeps it. */
  backgroundMediaId?: string | null;
  logoMediaId?: string | null;
}

/** Changes how the bracket image looks. Allowed at any time, even after the end (it is purely visual). */
export async function updateBracketStyle(db: DbOrTx, actor: Actor, tournamentId: string, input: BracketStyleInput): Promise<Tournament> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs personnalisent le bracket.');
  const t = await requireTournament(db, actor.guildId, tournamentId);
  const set: Partial<typeof tournaments.$inferInsert> = {};
  if (input.theme) {
    set.bracketTheme = validateTheme(input.theme);
    if (input.color === undefined) set.bracketColor = null; // a new theme brings its own colour
  }
  if (input.color !== undefined) set.bracketColor = input.color;
  if (input.neon !== undefined && input.neon !== null) set.bracketNeon = input.neon;
  if (input.backgroundMediaId !== undefined) set.bracketBgMediaId = input.backgroundMediaId;
  if (input.logoMediaId) set.logoMediaId = input.logoMediaId;
  if (Object.keys(set).length === 0) return t;
  const [row] = await db.update(tournaments).set(set).where(eq(tournaments.id, t.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.style', targetType: 'tournament', targetId: t.id, data: { ...set } });
  return row!;
}

export interface InfoMessageRef {
  channelId: string;
  messageId: string;
}

/** Remembers the public info message of a tournament so the bot can keep it up to date. */
export async function setInfoMessage(db: DbOrTx, tournamentId: string, ref: InfoMessageRef): Promise<void> {
  await db
    .update(tournaments)
    .set({ state: sql`${tournaments.state} || ${JSON.stringify({ infoMessage: ref })}::jsonb` })
    .where(eq(tournaments.id, tournamentId));
}

export function infoMessageOf(t: Tournament): InfoMessageRef | null {
  const ref = t.state.infoMessage as Partial<InfoMessageRef> | undefined;
  return ref && typeof ref.channelId === 'string' && typeof ref.messageId === 'string' ? { channelId: ref.channelId, messageId: ref.messageId } : null;
}

export async function requireTournament(db: DbOrTx, guildId: string, id: string): Promise<Tournament> {
  const t = await getTournament(db, guildId, id);
  if (!t) throw new NotFoundError('Tournoi introuvable.');
  return t;
}

// ─── Start & bracket generation ────────────────────────────────────────────

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Persists planned matches, assigning numbers and resolving pointer keys to ids. */
async function insertPlanned(tx: Tx, t: Tournament, planned: PlannedMatch[], startNumber: number, now: Date): Promise<Match[]> {
  const sorted = sortPlanned(planned);
  const ids = new Map<string, string>(sorted.map((p) => [p.key, crypto.randomUUID()]));
  const finalKeys = new Set(sorted.filter((p) => !p.next && (p.stage === 'main' || p.stage === 'playoff' || p.stage === 'grand_final' || p.stage === 'grand_final_reset')).map((p) => p.key));
  const rows: NewMatch[] = sorted.map((p, i) => ({
    id: ids.get(p.key)!,
    guildId: t.guildId,
    tournamentId: t.id,
    kind: 'tournament',
    game: t.game,
    number: startNumber + i,
    stage: p.stage,
    round: p.round,
    position: p.position,
    groupIndex: p.groupIndex,
    bestOf: finalKeys.has(p.key) && t.finalBestOf ? t.finalBestOf : t.bestOf,
    team1Id: p.team1,
    team2Id: p.team2,
    nextMatchId: p.next ? ids.get(p.next.key)! : null,
    nextSlot: p.next?.slot ?? null,
    loserNextMatchId: p.loserNext ? ids.get(p.loserNext.key)! : null,
    loserNextSlot: p.loserNext?.slot ?? null,
    ...(p.bye
      ? { status: 'completed' as const, winnerId: p.team1, completedAt: now }
      : { status: p.team1 && p.team2 ? ('ready' as const) : ('pending' as const) }),
  }));
  if (rows.length === 0) return [];
  return tx.insert(matches).values(rows).returning();
}

export type Seeding = 'registration' | 'random' | 'stats';

/**
 * Strength used for "stats" seeding, from recorded results on the tournament's game:
 * smoothed win rate (wins+1)/(played+2), so a 1-0 newcomer does not outrank a 30-10 team,
 * plus a small bonus per title. Ties are broken at random.
 */
export async function teamStrength(db: DbOrTx, guildId: string, teamId: string, game: string): Promise<number> {
  const s = await teamStats(db, guildId, teamId, { game });
  return (s.wins + 1) / (s.played + 2) + 0.02 * s.titles;
}

async function seedByStrength(db: DbOrTx, t: Tournament, entries: EntryWithTeam[]): Promise<EntryWithTeam[]> {
  const scored = await Promise.all(shuffle(entries).map(async (e) => ({ e, score: await teamStrength(db, t.guildId, e.teamId, t.game) })));
  // Strongest first: brackets put top seeds apart, and groups are filled in a snake (1-8, 2-7…) so pools are balanced.
  return scored.sort((a, b) => b.score - a.score).map((x) => x.e);
}

export async function startTournament(db: DbOrTx, actor: Actor, tournamentId: string, seeding: Seeding = 'registration'): Promise<{ tournament: Tournament; matches: Match[] }> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent lancer un tournoi.');
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(tournaments).where(and(eq(tournaments.guildId, actor.guildId), eq(tournaments.id, tournamentId))).for('update');
    if (!t) throw new NotFoundError('Tournoi introuvable.');
    if (t.status !== 'registration') throw new ConflictError('Ce tournoi a déjà été lancé ou est terminé.');
    let entries = await listEntries(tx, t.id, ['approved']);
    if (entries.length < 2) throw new UserError('Il faut au moins 2 équipes validées pour lancer le tournoi.');
    if (seeding === 'random') entries = shuffle(entries);
    if (seeding === 'stats') entries = await seedByStrength(tx, t, entries);
    const seeded = entries.map((e) => e.team.id);
    for (const [i, e] of entries.entries()) await tx.update(tournamentEntries).set({ seed: i + 1 }).where(eq(tournamentEntries.id, e.id));
    // Pending registrations are closed with the start.
    await tx.update(tournamentEntries).set({ status: 'rejected' }).where(and(eq(tournamentEntries.tournamentId, t.id), eq(tournamentEntries.status, 'pending')));

    let planned: PlannedMatch[];
    const state: Record<string, unknown> = {};
    switch (t.format) {
      case 'single_elimination':
        planned = planSingleElimination(seeded);
        break;
      case 'double_elimination':
        planned = planDoubleElimination(seeded);
        break;
      case 'round_robin':
        planned = planRoundRobin(seeded, 0);
        break;
      case 'swiss': {
        const rounds = t.swissRounds ?? defaultSwissRounds(seeded.length);
        if (rounds >= seeded.length) throw new UserError(`Trop de rondes suisses (${rounds}) pour ${seeded.length} équipes.`);
        state.swissRounds = rounds;
        state.currentRound = 1;
        planned = planSwissRound(1, pairSwissRound(seeded, []));
        break;
      }
      case 'group_stage':
      case 'groups_playoffs': {
        const groupCount = t.groupCount ?? 2;
        if (seeded.length < groupCount * 2) throw new UserError(`Il faut au moins ${groupCount * 2} équipes pour ${groupCount} groupes.`);
        const res = planGroups(seeded, groupCount);
        for (const [gi, g] of res.groups.entries()) {
          await tx.update(tournamentEntries).set({ groupIndex: gi }).where(and(eq(tournamentEntries.tournamentId, t.id), inArray(tournamentEntries.teamId, g)));
        }
        state.groups = res.groups;
        planned = res.matches;
        break;
      }
    }
    const now = new Date();
    const created = await insertPlanned(tx, t, planned, 1, now);
    const [updated] = await tx.update(tournaments).set({ status: 'ongoing', startedAt: now, state: { ...t.state, ...state } }).where(eq(tournaments.id, t.id)).returning();
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.start', targetType: 'tournament', targetId: t.id, data: { teams: seeded.length, matches: created.length, seeding } });
    return { tournament: updated!, matches: created };
  });
}

// ─── Results ───────────────────────────────────────────────────────────────

/** What changed after a result: the bot uses it to post announcements. */
export interface ProgressReport {
  match: Match;
  readyMatches: Match[];
  newRound?: { stage: 'swiss' | 'playoff'; round: number; matches: Match[] };
  completed?: { tournament: Tournament; winnerId: string; runnerUpId: string | null };
  awards: Award[];
}

function validateScore(bestOf: number, s1: number, s2: number): 1 | 2 {
  intInRange(s1, 'Score équipe 1', 0, 99);
  intInRange(s2, 'Score équipe 2', 0, 99);
  if (s1 === s2) throw new UserError('Les égalités ne sont pas autorisées : il faut un vainqueur.');
  const need = Math.ceil(bestOf / 2);
  if (bestOf > 1 && (Math.max(s1, s2) !== need || s1 + s2 > bestOf)) {
    throw new UserError(`Score incohérent pour un Bo${bestOf} : le vainqueur doit avoir exactement ${need} manche(s).`);
  }
  return s1 > s2 ? 1 : 2;
}

async function lockMatch(tx: Tx, guildId: string, matchId: string): Promise<Match> {
  const [m] = await tx.select().from(matches).where(and(eq(matches.guildId, guildId), eq(matches.id, matchId))).for('update');
  if (!m) throw new NotFoundError('Match introuvable.');
  return m;
}

async function actorTeamInMatch(db: DbOrTx, actor: Actor, m: Match): Promise<string | null> {
  for (const teamId of [m.team1Id, m.team2Id]) {
    if (!teamId) continue;
    const roles = await rolesInTeam(db, actor.guildId, teamId, actor.userId);
    if (roles.includes('captain') || roles.includes('manager')) return teamId;
  }
  return null;
}

/**
 * Declares a score.
 *  - Organizer: the result is validated immediately.
 *  - Captain/manager of a team: the score is recorded as "reported" and the opponent must
 *    confirm it. If the opponent reports the same score, it is validated automatically.
 */
export async function reportResult(
  db: DbOrTx,
  actor: Actor,
  matchId: string,
  score1: number,
  score2: number,
): Promise<{ status: 'validated'; progress: ProgressReport } | { status: 'reported'; match: Match } | { status: 'disputed'; match: Match }> {
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    if (m.status !== 'ready' && m.status !== 'reported') throw new ConflictError(m.status === 'completed' ? 'Ce match est déjà validé. Un organisateur peut corriger le score avec `/match correct`.' : 'Ce match ne peut pas encore être joué (adversaire inconnu).');
    const winnerSlot = validateScore(m.bestOf, score1, score2);
    if (isOrganizer(actor)) {
      const progress = await completeMatch(tx, m, { winnerSlot, score1, score2, forfeit: false, validatedBy: actor.userId });
      await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.validate', targetType: 'match', targetId: m.id, data: { score1, score2 } });
      return { status: 'validated' as const, progress };
    }
    const teamId = await actorTeamInMatch(tx, actor, m);
    if (!teamId) throw new PermissionError('Seuls les capitaines/managers des deux équipes ou un organisateur peuvent déclarer ce score.');
    if (m.status === 'reported' && m.reportedByTeamId && m.reportedByTeamId !== teamId) {
      if (m.reportedScore1 === score1 && m.reportedScore2 === score2) {
        const progress = await completeMatch(tx, m, { winnerSlot, score1, score2, forfeit: false, validatedBy: actor.userId });
        await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.confirm', targetType: 'match', targetId: m.id, data: { score1, score2 } });
        return { status: 'validated' as const, progress };
      }
      await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.dispute', targetType: 'match', targetId: m.id, data: { reported: [m.reportedScore1, m.reportedScore2], counter: [score1, score2] } });
      return { status: 'disputed' as const, match: m };
    }
    const [updated] = await tx
      .update(matches)
      .set({ status: 'reported', reportedBy: actor.userId, reportedByTeamId: teamId, reportedScore1: score1, reportedScore2: score2, reportedAt: new Date() })
      .where(eq(matches.id, m.id))
      .returning();
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.report', targetType: 'match', targetId: m.id, data: { score1, score2 } });
    return { status: 'reported' as const, match: updated! };
  });
}

/** Confirms a reported score (opponent captain/manager or organizer). */
export async function confirmResult(db: DbOrTx, actor: Actor, matchId: string): Promise<ProgressReport> {
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    if (m.status !== 'reported' || m.reportedScore1 === null || m.reportedScore2 === null) throw new ConflictError('Aucun score en attente de confirmation pour ce match.');
    if (!isOrganizer(actor)) {
      const teamId = await actorTeamInMatch(tx, actor, m);
      if (!teamId) throw new PermissionError('Seul le capitaine adverse ou un organisateur peut confirmer.');
      if (teamId === m.reportedByTeamId) throw new PermissionError('Le score doit être confirmé par l’équipe adverse.');
    }
    const progress = await completeMatch(tx, m, {
      winnerSlot: m.reportedScore1 > m.reportedScore2 ? 1 : 2,
      score1: m.reportedScore1,
      score2: m.reportedScore2,
      forfeit: false,
      validatedBy: actor.userId,
    });
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.confirm', targetType: 'match', targetId: m.id });
    return progress;
  });
}

/** Rejects a reported score: the match goes back to "ready" and organizers arbitrate. */
export async function disputeResult(db: DbOrTx, actor: Actor, matchId: string): Promise<Match> {
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    if (m.status !== 'reported') throw new ConflictError('Aucun score en attente pour ce match.');
    if (!isOrganizer(actor)) {
      const teamId = await actorTeamInMatch(tx, actor, m);
      if (!teamId || teamId === m.reportedByTeamId) throw new PermissionError('Seul le capitaine adverse ou un organisateur peut contester.');
    }
    const [updated] = await tx
      .update(matches)
      .set({ status: 'ready', reportedBy: null, reportedByTeamId: null, reportedScore1: null, reportedScore2: null, reportedAt: null })
      .where(eq(matches.id, m.id))
      .returning();
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.dispute', targetType: 'match', targetId: m.id, data: { reported: [m.reportedScore1, m.reportedScore2] } });
    return updated!;
  });
}

/** Declares a forfeit. Organizers for any team; captains/managers for their own team. */
export async function declareForfeit(db: DbOrTx, actor: Actor, matchId: string, forfeitingTeamId: string): Promise<ProgressReport> {
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    if (m.status !== 'ready' && m.status !== 'reported') throw new ConflictError('Ce match n’est pas en cours.');
    if (forfeitingTeamId !== m.team1Id && forfeitingTeamId !== m.team2Id) throw new UserError('Cette équipe ne joue pas ce match.');
    if (!isOrganizer(actor)) {
      const roles = await rolesInTeam(tx, actor.guildId, forfeitingTeamId, actor.userId);
      if (!roles.includes('captain') && !roles.includes('manager')) throw new PermissionError('Seul un organisateur, ou le capitaine de l’équipe concernée, peut déclarer forfait.');
    }
    const progress = await completeMatch(tx, m, { winnerSlot: forfeitingTeamId === m.team1Id ? 2 : 1, score1: null, score2: null, forfeit: true, validatedBy: actor.userId });
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.forfeit', targetType: 'match', targetId: m.id, data: { team: forfeitingTeamId } });
    return progress;
  });
}

/** Disqualifies a team: every open match it plays (now or later) is forfeited. */
export async function disqualifyTeam(db: DbOrTx, actor: Actor, tournamentId: string, teamId: string): Promise<ProgressReport[]> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent disqualifier une équipe.');
  return db.transaction(async (tx) => {
    const t = await requireTournament(tx, actor.guildId, tournamentId);
    if (t.status !== 'ongoing') throw new UserError('Le tournoi n’est pas en cours.');
    const res = await tx
      .update(tournamentEntries)
      .set({ status: 'disqualified' })
      .where(and(eq(tournamentEntries.tournamentId, t.id), eq(tournamentEntries.teamId, teamId), eq(tournamentEntries.status, 'approved')))
      .returning();
    if (res.length === 0) throw new NotFoundError('Cette équipe ne participe pas (ou plus) au tournoi.');
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.disqualify', targetType: 'tournament', targetId: t.id, data: { team: teamId } });
    return forfeitDisqualified(tx, t.id, actor.userId);
  });
}

/** Forfeits every playable match involving a disqualified team (repeats until stable). */
async function forfeitDisqualified(tx: Tx, tournamentId: string, actorId: string): Promise<ProgressReport[]> {
  const reports: ProgressReport[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const dq = await tx.select({ teamId: tournamentEntries.teamId }).from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, tournamentId), eq(tournamentEntries.status, 'disqualified')));
    if (dq.length === 0) break;
    const ids = dq.map((d) => d.teamId);
    const [m] = await tx
      .select()
      .from(matches)
      .where(and(eq(matches.tournamentId, tournamentId), inArray(matches.status, ['ready', 'reported']), or(inArray(matches.team1Id, ids), inArray(matches.team2Id, ids))))
      .orderBy(asc(matches.number))
      .limit(1)
      .for('update');
    if (!m) break;
    const t1dq = ids.includes(m.team1Id!);
    const t2dq = ids.includes(m.team2Id!);
    // Both disqualified: team1 is arbitrarily advanced as a forfeit winner to keep the bracket moving.
    const winnerSlot = t1dq && !t2dq ? 2 : 1;
    reports.push(await completeMatch(tx, m, { winnerSlot, score1: null, score2: null, forfeit: true, validatedBy: actorId }, { skipDqCheck: true }));
  }
  return reports;
}

interface CompleteInput {
  winnerSlot: 1 | 2;
  score1: number | null;
  score2: number | null;
  forfeit: boolean;
  validatedBy: string;
}

/** Validates a match, snapshots lineups, advances teams and moves the tournament forward. */
async function completeMatch(tx: Tx, m: Match, input: CompleteInput, opts: { skipDqCheck?: boolean } = {}): Promise<ProgressReport> {
  if (!m.team1Id || !m.team2Id) throw new ConflictError('Ce match n’a pas encore ses deux équipes.');
  const winnerId = input.winnerSlot === 1 ? m.team1Id : m.team2Id;
  const loserId = input.winnerSlot === 1 ? m.team2Id : m.team1Id;
  const now = new Date();
  const [done] = await tx
    .update(matches)
    .set({ status: 'completed', winnerId, loserId, score1: input.score1, score2: input.score2, forfeit: input.forfeit, validatedBy: input.validatedBy, completedAt: now })
    .where(eq(matches.id, m.id))
    .returning();
  const awardsGranted: Award[] = [];
  if (!input.forfeit) {
    await snapshotLineups(tx, done!);
    awardsGranted.push(...(await evaluateMatchAwards(tx, m.guildId, m.id)));
  }
  const readyMatches: Match[] = [];
  if (m.nextMatchId && m.nextSlot) readyMatches.push(...(await fillSlot(tx, m.nextMatchId, m.nextSlot as 1 | 2, winnerId)));
  if (m.loserNextMatchId && m.loserNextSlot) readyMatches.push(...(await fillSlot(tx, m.loserNextMatchId, m.loserNextSlot as 1 | 2, loserId)));

  const report: ProgressReport = { match: done!, readyMatches, awards: awardsGranted };
  if (m.tournamentId) {
    if (m.stage === 'grand_final') {
      const [reset] = await tx.select().from(matches).where(and(eq(matches.tournamentId, m.tournamentId), eq(matches.stage, 'grand_final_reset')));
      if (reset) {
        if (input.winnerSlot === 2) {
          const [r] = await tx.update(matches).set({ team1Id: m.team1Id, team2Id: m.team2Id, status: 'ready' }).where(eq(matches.id, reset.id)).returning();
          readyMatches.push(r!);
        } else {
          await tx.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, reset.id));
        }
      }
    }
    await advanceTournament(tx, m.tournamentId, report);
    if (!opts.skipDqCheck && !report.completed) {
      const more = await forfeitDisqualified(tx, m.tournamentId, input.validatedBy);
      for (const r of more) {
        report.readyMatches.push(...r.readyMatches);
        report.awards.push(...r.awards);
        if (r.newRound) report.newRound = r.newRound;
        if (r.completed) report.completed = r.completed;
      }
    }
    report.readyMatches = report.readyMatches.filter((r, i, a) => a.findIndex((x) => x.id === r.id) === i);
  }
  return report;
}

async function fillSlot(tx: Tx, matchId: string, slot: 1 | 2, teamId: string): Promise<Match[]> {
  const [next] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update');
  if (!next) return [];
  const t1 = slot === 1 ? teamId : next.team1Id;
  const t2 = slot === 2 ? teamId : next.team2Id;
  const status = t1 && t2 ? 'ready' : 'pending';
  const [updated] = await tx.update(matches).set({ team1Id: t1, team2Id: t2, status }).where(eq(matches.id, matchId)).returning();
  return status === 'ready' ? [updated!] : [];
}

/** Starters (captain + players) of each team at validation time. */
async function snapshotLineups(tx: Tx, m: Match): Promise<void> {
  await tx.delete(matchParticipants).where(eq(matchParticipants.matchId, m.id));
  for (const teamId of [m.team1Id!, m.team2Id!]) {
    const lineup = await tx
      .select({ playerId: teamMembers.playerId, role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), inArray(teamMembers.role, ['captain', 'player'])));
    if (lineup.length === 0) continue;
    await tx
      .insert(matchParticipants)
      .values(lineup.map((l) => ({ guildId: m.guildId, matchId: m.id, teamId, playerId: l.playerId, wasCaptain: l.role === 'captain', won: m.winnerId === teamId })))
      .onConflictDoNothing();
  }
}

async function teamIdsOf(tx: DbOrTx, tournamentId: string): Promise<string[]> {
  const rows = await tx
    .select({ teamId: tournamentEntries.teamId })
    .from(tournamentEntries)
    .where(and(eq(tournamentEntries.tournamentId, tournamentId), inArray(tournamentEntries.status, ['approved', 'disqualified'])))
    .orderBy(sql`${tournamentEntries.seed} asc nulls last`);
  return rows.map((r) => r.teamId);
}

export async function computeTournamentStandings(db: DbOrTx, t: Tournament, stage?: 'group' | 'swiss'): Promise<{ groupIndex: number | null; standings: Standing[] }[]> {
  const ms = await listMatches(db, t.id);
  const ids = await teamIdsOf(db, t.id);
  if (t.format === 'group_stage' || t.format === 'groups_playoffs') {
    const groups = (t.state.groups as string[][] | undefined) ?? [ids];
    return groups.map((g, gi) => ({ groupIndex: gi, standings: computeStandings(g, ms.filter((m) => m.stage === 'group' && m.groupIndex === gi)) }));
  }
  const relevant = ms.filter((m) => !stage || m.stage === stage);
  return [{ groupIndex: null, standings: computeStandings(ids, relevant, { swiss: t.format === 'swiss' }) }];
}

async function advanceTournament(tx: Tx, tournamentId: string, report: ProgressReport): Promise<void> {
  const [t] = await tx.select().from(tournaments).where(eq(tournaments.id, tournamentId)).for('update');
  if (!t || t.status !== 'ongoing') return;
  const ms = await listMatches(tx, t.id);
  const open = (list: Match[]) => list.some((m) => m.status === 'pending' || m.status === 'ready' || m.status === 'reported');
  const now = new Date();

  const finish = async (winnerId: string, runnerUpId: string | null) => {
    const [updated] = await tx.update(tournaments).set({ status: 'completed', completedAt: now, winnerTeamId: winnerId, runnerUpTeamId: runnerUpId }).where(eq(tournaments.id, t.id)).returning();
    report.completed = { tournament: updated!, winnerId, runnerUpId };
    report.awards.push(...(await grantTournamentAwards(tx, updated!, ms, winnerId, runnerUpId)));
  };

  switch (t.format) {
    case 'single_elimination':
    case 'double_elimination': {
      if (open(ms)) return;
      const finalMatch =
        t.format === 'double_elimination'
          ? (ms.find((m) => m.stage === 'grand_final_reset' && m.status === 'completed') ?? ms.find((m) => m.stage === 'grand_final'))
          : ms.find((m) => m.stage === 'main' && !m.nextMatchId);
      if (finalMatch?.winnerId) await finish(finalMatch.winnerId, finalMatch.loserId);
      return;
    }
    case 'round_robin':
    case 'group_stage': {
      if (open(ms)) return;
      const tables = await computeTournamentStandings(tx, t);
      if (tables.length === 1) {
        const st = tables[0]!.standings;
        await finish(st[0]!.teamId, st[1]?.teamId ?? null);
      } else {
        // Several groups without playoffs: the best group winner overall takes the title.
        const leaders = computeStandings(tables.map((g) => g.standings[0]!.teamId), ms.filter((m) => m.stage === 'group'));
        const firsts = tables.map((g) => g.standings[0]!).sort((a, b) => b.wins - a.wins || b.diff - a.diff || leaders.findIndex((l) => l.teamId === a.teamId) - leaders.findIndex((l) => l.teamId === b.teamId));
        await finish(firsts[0]!.teamId, firsts[1]?.teamId ?? null);
      }
      return;
    }
    case 'groups_playoffs': {
      const groupMs = ms.filter((m) => m.stage === 'group');
      const playoffMs = ms.filter((m) => m.stage === 'playoff');
      if (playoffMs.length === 0) {
        if (open(groupMs)) return;
        const tables = await computeTournamentStandings(tx, t);
        const seeds = playoffSeeding(tables.map((g) => g.standings), t.advancePerGroup ?? 2);
        const dq = new Set((await tx.select({ teamId: tournamentEntries.teamId }).from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, t.id), eq(tournamentEntries.status, 'disqualified')))).map((r) => r.teamId));
        const qualified = seeds.filter((s) => !dq.has(s));
        if (qualified.length < 2) {
          await finish(qualified[0] ?? seeds[0]!, null);
          return;
        }
        const created = await insertPlanned(tx, t, planSingleElimination(qualified, 'playoff'), ms.length + 1, now);
        await tx.update(tournaments).set({ state: { ...t.state, playoffs: true } }).where(eq(tournaments.id, t.id));
        report.newRound = { stage: 'playoff', round: 1, matches: created.filter((m) => m.status === 'ready') };
        return;
      }
      if (open(playoffMs)) return;
      const final = playoffMs.find((m) => !m.nextMatchId);
      if (final?.winnerId) await finish(final.winnerId, final.loserId);
      return;
    }
    case 'swiss': {
      if (open(ms)) return;
      const totalRounds = Number(t.state.swissRounds ?? t.swissRounds ?? defaultSwissRounds((await teamIdsOf(tx, t.id)).length));
      const current = Number(t.state.currentRound ?? 1);
      const [table] = await computeTournamentStandings(tx, t);
      const standings = table!.standings;
      if (current >= totalRounds) {
        await finish(standings[0]!.teamId, standings[1]?.teamId ?? null);
        return;
      }
      const dq = new Set((await tx.select({ teamId: tournamentEntries.teamId }).from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, t.id), eq(tournamentEntries.status, 'disqualified')))).map((r) => r.teamId));
      const ranked = standings.map((s) => s.teamId).filter((id) => !dq.has(id));
      if (ranked.length < 2) {
        await finish(standings[0]!.teamId, standings[1]?.teamId ?? null);
        return;
      }
      const next = current + 1;
      const created = await insertPlanned(tx, t, planSwissRound(next, pairSwissRound(ranked, ms)), ms.length + 1, now);
      await tx.update(tournaments).set({ state: { ...t.state, currentRound: next } }).where(eq(tournaments.id, t.id));
      report.newRound = { stage: 'swiss', round: next, matches: created.filter((m) => m.status === 'ready') };
      return;
    }
  }
}

/** Champion / finalist / undefeated awards for the teams and the players who played. */
async function grantTournamentAwards(tx: Tx, t: Tournament, ms: Match[], winnerId: string, runnerUpId: string | null): Promise<Award[]> {
  const out: Award[] = [];
  const playersOf = async (teamId: string) => {
    const rows = await tx
      .selectDistinct({ playerId: matchParticipants.playerId })
      .from(matchParticipants)
      .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
      .where(and(eq(matches.tournamentId, t.id), eq(matchParticipants.teamId, teamId)));
    return rows.map((r) => r.playerId);
  };
  const give = async (code: string, teamId: string) => {
    const a = await grantAward(tx, { guildId: t.guildId, code, teamId, tournamentId: t.id, dedupeKey: `${code}:${t.id}:team:${teamId}` });
    if (a) out.push(a);
    for (const playerId of await playersOf(teamId)) {
      const p = await grantAward(tx, { guildId: t.guildId, code, playerId, teamId, tournamentId: t.id, dedupeKey: `${code}:${t.id}:player:${playerId}` });
      if (p) out.push(p);
    }
  };
  await give('CHAMPION', winnerId);
  if (runnerUpId) await give('FINALIST', runnerUpId);
  const lost = ms.some((m) => m.status === 'completed' && m.loserId === winnerId);
  const played = ms.some((m) => m.status === 'completed' && m.winnerId === winnerId && m.team2Id);
  if (!lost && played) await give('UNDEFEATED', winnerId);
  return out;
}

// ─── Corrections & administration ──────────────────────────────────────────

/**
 * Corrects a validated result. Allowed while no match depending on it has been played
 * (and, for league formats, while the next phase has not been generated).
 */
/** Throws unless a validated match can still be changed; resets the grand-final rematch if needed. */
async function prepareCorrection(tx: Tx, actor: Actor, m: Match): Promise<void> {
  if (m.status !== 'completed' || !m.team1Id || !m.team2Id) throw new ConflictError('Seul un match validé (avec deux équipes) peut être corrigé.');
  if (m.tournamentId) {
    const t = await requireTournament(tx, actor.guildId, m.tournamentId);
    if (t.status !== 'ongoing') throw new ConflictError('Le tournoi est terminé : ses résultats sont figés.');
    for (const depId of [m.nextMatchId, m.loserNextMatchId]) {
      if (!depId) continue;
      const [dep] = await tx.select().from(matches).where(eq(matches.id, depId));
      if (dep && (dep.status === 'completed' || dep.status === 'reported')) throw new ConflictError(`Impossible : le match suivant (#${dep.number}) a déjà été joué.`);
    }
    if (m.stage === 'grand_final') {
      const [reset] = await tx.select().from(matches).where(and(eq(matches.tournamentId, t.id), eq(matches.stage, 'grand_final_reset')));
      if (reset && (reset.status === 'completed' || reset.status === 'reported')) throw new ConflictError('La revanche de la grande finale a déjà été jouée.');
      if (reset) await tx.update(matches).set({ team1Id: null, team2Id: null, status: 'pending' }).where(eq(matches.id, reset.id));
    }
    if (m.stage === 'swiss' && m.round < Number(t.state.currentRound ?? 1)) throw new ConflictError('La ronde suivante a déjà été générée : ce résultat est figé.');
    if (m.stage === 'group' && t.state.playoffs) throw new ConflictError('Les playoffs ont déjà été générés : les résultats de groupes sont figés.');
  }
  await revokeMatchAwards(tx, actor.guildId, m.id);
}

export async function correctResult(db: DbOrTx, actor: Actor, matchId: string, score1: number, score2: number): Promise<ProgressReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent corriger un résultat.');
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    await prepareCorrection(tx, actor, m);
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.correct', targetType: 'match', targetId: m.id, data: { from: [m.score1, m.score2, m.forfeit], to: [score1, score2] } });
    const winnerSlot = validateScore(m.bestOf, score1, score2);
    return completeMatch(tx, { ...m }, { winnerSlot, score1, score2, forfeit: false, validatedBy: actor.userId });
  });
}

/**
 * Live mode: an organizer designates the winner of a match with one click, without a score
 * (no score is invented: score columns stay empty). Works on a match to play, and also on an
 * already validated match to fix a misclick, as long as nothing depending on it was played.
 */
export async function setMatchWinner(db: DbOrTx, actor: Actor, matchId: string, winnerSlot: 1 | 2): Promise<ProgressReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs désignent les vainqueurs.');
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    if (m.status === 'completed') {
      await prepareCorrection(tx, actor, m);
      await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.correct', targetType: 'match', targetId: m.id, data: { from: [m.winnerId], to: winnerSlot } });
    } else if (m.status === 'ready' || m.status === 'reported') {
      await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.validate', targetType: 'match', targetId: m.id, data: { winnerSlot } });
    } else {
      throw new ConflictError('Ce match ne peut pas encore être joué (adversaire inconnu).');
    }
    return completeMatch(tx, m, { winnerSlot, score1: null, score2: null, forfeit: false, validatedBy: actor.userId });
  });
}

/** Schedules (or reschedules) a match. */
export async function scheduleMatch(db: DbOrTx, actor: Actor, matchId: string, at: Date | null): Promise<Match> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs planifient les matchs.');
  const m = await getMatch(db, actor.guildId, matchId);
  if (m.status === 'completed' || m.status === 'cancelled') throw new ConflictError('Ce match est terminé.');
  const [row] = await db.update(matches).set({ scheduledAt: at }).where(eq(matches.id, m.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'match.schedule', targetType: 'match', targetId: m.id, data: { at: at?.toISOString() ?? null } });
  return row!;
}

/** Organizer designates the MVP of a played match (must be in the recorded lineup). */
export async function setMatchMvp(db: DbOrTx, actor: Actor, matchId: string, userId: string): Promise<Award> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs désignent le MVP.');
  return db.transaction(async (tx) => {
    const m = await lockMatch(tx, actor.guildId, matchId);
    if (m.status !== 'completed' || m.forfeit) throw new ConflictError('Le MVP se désigne sur un match joué et validé.');
    const player = await getPlayerByUser(tx, actor.guildId, userId);
    if (!player) throw new NotFoundError('Ce membre n’a pas de profil joueur.');
    const [inLineup] = await tx.select().from(matchParticipants).where(and(eq(matchParticipants.matchId, m.id), eq(matchParticipants.playerId, player.id)));
    if (!inLineup) throw new UserError(`${player.competitiveName} ne figure pas dans la composition enregistrée de ce match.`);
    // One MVP per match: replace a previous designation.
    await tx.delete(awards).where(and(eq(awards.matchId, m.id), eq(awards.code, 'MVP')));
    await tx.update(matches).set({ mvpPlayerId: player.id }).where(eq(matches.id, m.id));
    const award = await grantAward(tx, { guildId: actor.guildId, code: 'MVP', playerId: player.id, teamId: inLineup.teamId, matchId: m.id, tournamentId: m.tournamentId, awardedBy: actor.userId });
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.mvp', targetType: 'match', targetId: m.id, data: { player: player.userId } });
    return award!;
  });
}

export async function cancelTournament(db: DbOrTx, actor: Actor, tournamentId: string): Promise<Tournament> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent annuler un tournoi.');
  return db.transaction(async (tx) => {
    const t = await requireTournament(tx, actor.guildId, tournamentId);
    if (t.status === 'completed' || t.status === 'cancelled') throw new ConflictError('Ce tournoi est déjà terminé.');
    await tx.update(matches).set({ status: 'cancelled' }).where(and(eq(matches.tournamentId, t.id), ne(matches.status, 'completed')));
    const [row] = await tx.update(tournaments).set({ status: 'cancelled', completedAt: new Date() }).where(eq(tournaments.id, t.id)).returning();
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.cancel', targetType: 'tournament', targetId: t.id });
    return row!;
  });
}

/** Open matches a user can act on (as captain/manager), or all open matches for organizers. */
export async function openMatchesFor(db: DbOrTx, actor: Actor, tournamentId: string): Promise<Match[]> {
  const ms = await db
    .select()
    .from(matches)
    .where(and(eq(matches.tournamentId, tournamentId), eq(matches.guildId, actor.guildId), inArray(matches.status, ['ready', 'reported'])))
    .orderBy(asc(matches.number));
  if (isOrganizer(actor)) return ms;
  const out: Match[] = [];
  for (const m of ms) if (await actorTeamInMatch(db, actor, m)) out.push(m);
  return out;
}

// ─── Standalone matches (scrims, friendlies) ───────────────────────────────

export async function recordStandaloneMatch(
  db: DbOrTx,
  actor: Actor,
  input: { team1Id: string; team2Id: string; score1: number; score2: number; kind: 'scrim' | 'friendly'; bestOf?: number; playedAt?: Date | null },
): Promise<ProgressReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs enregistrent les résultats officiels.');
  if (input.team1Id === input.team2Id) throw new UserError('Une équipe ne peut pas jouer contre elle-même.');
  const t1 = await requireTeam(db, actor.guildId, input.team1Id);
  const t2 = await requireTeam(db, actor.guildId, input.team2Id);
  if (t1.game.toLowerCase() !== t2.game.toLowerCase()) throw new UserError('Les deux équipes doivent jouer au même jeu.');
  const bestOf = validateBestOf(input.bestOf ?? 1, 'Format');
  const winnerSlot = validateScore(bestOf, input.score1, input.score2);
  return db.transaction(async (tx) => {
    const [m] = await tx
      .insert(matches)
      .values({ guildId: actor.guildId, kind: input.kind, game: t1.game, bestOf, team1Id: t1.id, team2Id: t2.id, status: 'ready', stage: 'main' })
      .returning();
    const report = await completeMatch(tx, m!, { winnerSlot, score1: input.score1, score2: input.score2, forfeit: false, validatedBy: actor.userId });
    if (input.playedAt) {
      // Imported history keeps its real date.
      const [dated] = await tx.update(matches).set({ completedAt: input.playedAt, createdAt: input.playedAt }).where(eq(matches.id, m!.id)).returning();
      report.match = dated!;
    }
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'match.record', targetType: 'match', targetId: m!.id, data: { kind: input.kind, score: [input.score1, input.score2] } });
    return report;
  });
}

export async function teamNames(db: DbOrTx, ids: (string | null | undefined)[]): Promise<Map<string, Team>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (list.length === 0) return new Map();
  const rows = await db.select().from(teams).where(inArray(teams.id, list));
  return new Map(rows.map((r) => [r.id, r]));
}
