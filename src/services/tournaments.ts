import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { DbOrTransaction, Transaction } from '../db/client.js';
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
  type RoundPoints,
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
import { assertRoundScoresMatch, MAX_BEST_OF_WITH_POINTS, MAX_ROUND_POINTS } from './roundScore.js';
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

export async function getTournament(db: DbOrTransaction, guildId: string, id: string): Promise<Tournament | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const [row] = await db.select().from(tournaments).where(and(eq(tournaments.guildId, guildId), eq(tournaments.id, id)));
  return row;
}

export async function findTournament(db: DbOrTransaction, guildId: string, idOrName: string): Promise<Tournament> {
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

export async function searchTournaments(db: DbOrTransaction, guildId: string, query: string, options: { activeOnly?: boolean } = {}) {
  const pattern = `%${query.replace(/[%_\\]/g, (special) => `\\${special}`)}%`;
  const conditions = [eq(tournaments.guildId, guildId), ilike(tournaments.name, pattern)];
  if (options.activeOnly) conditions.push(inArray(tournaments.status, ['registration', 'ongoing']));
  return db.select().from(tournaments).where(and(...conditions)).orderBy(sql`${tournaments.createdAt} desc`).limit(25);
}

export async function listTournaments(db: DbOrTransaction, guildId: string, statuses?: Tournament['status'][]) {
  const conditions = [eq(tournaments.guildId, guildId)];
  if (statuses?.length) conditions.push(inArray(tournaments.status, statuses));
  return db.select().from(tournaments).where(and(...conditions)).orderBy(sql`${tournaments.createdAt} desc`).limit(25);
}

export interface EntryWithTeam extends TournamentEntry {
  team: Team;
}

export async function listEntries(db: DbOrTransaction, tournamentId: string, statuses?: TournamentEntry['status'][]): Promise<EntryWithTeam[]> {
  const conditions = [eq(tournamentEntries.tournamentId, tournamentId)];
  if (statuses?.length) conditions.push(inArray(tournamentEntries.status, statuses));
  const rows = await db
    .select({ entry: tournamentEntries, team: teams })
    .from(tournamentEntries)
    .innerJoin(teams, eq(teams.id, tournamentEntries.teamId))
    .where(and(...conditions))
    .orderBy(sql`${tournamentEntries.seed} asc nulls last`, asc(tournamentEntries.createdAt));
  return rows.map((row) => ({ ...row.entry, team: row.team }));
}

export async function listMatches(db: DbOrTransaction, tournamentId: string): Promise<Match[]> {
  return db.select().from(matches).where(eq(matches.tournamentId, tournamentId)).orderBy(asc(matches.number));
}

export async function getMatchByNumber(db: DbOrTransaction, tournamentId: string, number: number): Promise<Match> {
  const [match] = await db.select().from(matches).where(and(eq(matches.tournamentId, tournamentId), eq(matches.number, number)));
  if (!match) throw new NotFoundError(`Match #${number} introuvable dans ce tournoi.`);
  return match;
}

export async function getMatch(db: DbOrTransaction, guildId: string, matchId: string): Promise<Match> {
  if (!/^[0-9a-f-]{36}$/i.test(matchId)) throw new NotFoundError('Match introuvable.');
  const [match] = await db.select().from(matches).where(and(eq(matches.guildId, guildId), eq(matches.id, matchId)));
  if (!match) throw new NotFoundError('Match introuvable.');
  return match;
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
  /** Points needed to win a round; null or absent: rounds are reported by clicking the winner. */
  roundPoints?: number | null;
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
  if (!BRACKET_THEMES.some((theme) => theme.id === id)) throw new UserError(`Thème inconnu. Thèmes : ${BRACKET_THEMES.map((theme) => theme.label).join(', ')}.`);
  return id;
}

function validateBestOf(bestOf: number, field: string): number {
  intInRange(bestOf, field, 1, 9);
  if (bestOf % 2 === 0) throw new UserError(`${field} : doit être impair (Bo1, Bo3, Bo5…), les égalités ne sont pas gérées.`);
  return bestOf;
}

export async function createTournament(db: DbOrTransaction, actor: Actor, input: TournamentInput): Promise<Tournament> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent créer des tournois.');
  const [guildSettings] = await db.select({ games: guilds.games }).from(guilds).where(eq(guilds.id, actor.guildId));
  const maxTeams = intInRange(input.maxTeams, 'Nombre maximal d’équipes', 2, MAX_TEAMS_LIMIT);
  const values: typeof tournaments.$inferInsert = {
    guildId: actor.guildId,
    name: requireText(input.name, 'Nom du tournoi', { min: 3, max: 60 }),
    game: resolveGame(input.game, guildSettings?.games ?? []),
    format: input.format,
    maxTeams,
    description: optionalText(input.description, 'Description', 1000),
    requirements: optionalText(input.requirements, 'Conditions de participation', 500),
    bestOf: validateBestOf(input.bestOf ?? 1, 'Format des matchs'),
    finalBestOf: input.finalBestOf ? validateBestOf(input.finalBestOf, 'Format de la finale') : null,
    roundPoints: validateRoundPoints(input.roundPoints, input.bestOf ?? 1, input.finalBestOf ?? null),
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
      const advancePerGroup = intInRange(input.advancePerGroup ?? 2, 'Qualifiés par groupe', 1, 8);
      if (groups * advancePerGroup < 2) throw new UserError('Il faut au moins 2 équipes qualifiées pour les playoffs.');
      values.advancePerGroup = advancePerGroup;
    }
  }
  const [row] = await db.insert(tournaments).values(values).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.create', targetType: 'tournament', targetId: row!.id, data: { name: row!.name, format: row!.format } });
  return row!;
}

async function rosterSize(db: DbOrTransaction, teamId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), inArray(teamMembers.role, ['captain', 'player', 'substitute'])));
  return row?.count ?? 0;
}

/**
 * Registers a team. Captains/managers register their own team (pending validation);
 * organizers' registrations are approved immediately. Double registration is blocked
 * by a unique index.
 */
export async function registerTeam(db: DbOrTransaction, actor: Actor, tournamentId: string, teamId: string): Promise<EntryWithTeam> {
  const tournament = await requireTournament(db, actor.guildId, tournamentId);
  const team = await requireTeam(db, actor.guildId, teamId);
  assertCanManageTeam(actor, await rolesInTeam(db, actor.guildId, team.id, actor.userId));
  if (tournament.status !== 'registration') throw new UserError('Les inscriptions de ce tournoi sont fermées.');
  if (team.game.toLowerCase() !== tournament.game.toLowerCase()) throw new UserError(`Ce tournoi se joue sur **${tournament.game}**, pas sur ${team.game}.`);
  const size = await rosterSize(db, team.id);
  if (size < tournament.minRosterSize) throw new UserError(`Effectif insuffisant : ${size} joueur(s), ${tournament.minRosterSize} requis.`);
  const autoApprove = isOrganizer(actor);
  return db.transaction(async (transaction) => {
    await transaction.select({ id: tournaments.id }).from(tournaments).where(eq(tournaments.id, tournament.id)).for('update');
    const [existing] = await transaction.select().from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, tournament.id), eq(tournamentEntries.teamId, team.id)));
    if (existing && ['pending', 'approved'].includes(existing.status)) throw new ConflictError(`**${team.name}** est déjà inscrite à ce tournoi.`);
    if (existing && ['rejected', 'disqualified'].includes(existing.status) && !isOrganizer(actor)) {
      throw new PermissionError('Cette inscription a été refusée par les organisateurs.');
    }
    const [activeEntries] = await transaction
      .select({ count: sql<number>`count(*)::int` })
      .from(tournamentEntries)
      .where(and(eq(tournamentEntries.tournamentId, tournament.id), inArray(tournamentEntries.status, ['pending', 'approved'])));
    if ((activeEntries?.count ?? 0) >= tournament.maxTeams) throw new ConflictError('Le tournoi est complet.');
    const status = autoApprove ? 'approved' : 'pending';
    let entry: TournamentEntry;
    try {
      if (existing) {
        [entry] = (await transaction.update(tournamentEntries).set({ status, registeredBy: actor.userId, createdAt: new Date() }).where(eq(tournamentEntries.id, existing.id)).returning()) as [TournamentEntry];
      } else {
        [entry] = (await transaction.insert(tournamentEntries).values({ guildId: actor.guildId, tournamentId: tournament.id, teamId: team.id, status, registeredBy: actor.userId }).returning()) as [TournamentEntry];
      }
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError(`**${team.name}** est déjà inscrite à ce tournoi.`);
      throw error;
    }
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.register', targetType: 'tournament', targetId: tournament.id, data: { team: team.id, status } });
    return { ...entry, team };
  });
}

export async function withdrawTeam(db: DbOrTransaction, actor: Actor, tournamentId: string, teamId: string): Promise<void> {
  const tournament = await requireTournament(db, actor.guildId, tournamentId);
  const team = await requireTeam(db, actor.guildId, teamId);
  assertCanManageTeam(actor, await rolesInTeam(db, actor.guildId, team.id, actor.userId));
  if (tournament.status !== 'registration') throw new UserError('Le tournoi a commencé : un organisateur doit déclarer un forfait ou une disqualification.');
  const withdrawn = await db
    .update(tournamentEntries)
    .set({ status: 'withdrawn' })
    .where(and(eq(tournamentEntries.tournamentId, tournament.id), eq(tournamentEntries.teamId, team.id), inArray(tournamentEntries.status, ['pending', 'approved'])))
    .returning();
  if (withdrawn.length === 0) throw new NotFoundError(`**${team.name}** n’est pas inscrite à ce tournoi.`);
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.withdraw', targetType: 'tournament', targetId: tournament.id, data: { team: team.id } });
}

export async function reviewEntry(db: DbOrTransaction, actor: Actor, entryId: number, approve: boolean): Promise<EntryWithTeam> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs valident les inscriptions.');
  return db.transaction(async (transaction) => {
    const [row] = await transaction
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
      const [approvedEntries] = await transaction
        .select({ count: sql<number>`count(*)::int` })
        .from(tournamentEntries)
        .where(and(eq(tournamentEntries.tournamentId, row.tournament.id), eq(tournamentEntries.status, 'approved')));
      if ((approvedEntries?.count ?? 0) >= row.tournament.maxTeams) throw new ConflictError('Le tournoi est complet.');
    }
    const [entry] = await transaction.update(tournamentEntries).set({ status: approve ? 'approved' : 'rejected' }).where(eq(tournamentEntries.id, entryId)).returning();
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: approve ? 'tournament.entry_approve' : 'tournament.entry_reject', targetType: 'tournament', targetId: row.tournament.id, data: { team: row.team.id } });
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
export async function updateBracketStyle(db: DbOrTransaction, actor: Actor, tournamentId: string, input: BracketStyleInput): Promise<Tournament> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs personnalisent le bracket.');
  const tournament = await requireTournament(db, actor.guildId, tournamentId);
  const set: Partial<typeof tournaments.$inferInsert> = {};
  if (input.theme) {
    set.bracketTheme = validateTheme(input.theme);
    if (input.color === undefined) set.bracketColor = null; // a new theme brings its own colour
  }
  if (input.color !== undefined) set.bracketColor = input.color;
  if (input.neon !== undefined && input.neon !== null) set.bracketNeon = input.neon;
  if (input.backgroundMediaId !== undefined) set.bracketBgMediaId = input.backgroundMediaId;
  if (input.logoMediaId) set.logoMediaId = input.logoMediaId;
  if (Object.keys(set).length === 0) return tournament;
  const [row] = await db.update(tournaments).set(set).where(eq(tournaments.id, tournament.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.style', targetType: 'tournament', targetId: tournament.id, data: { ...set } });
  return row!;
}

export interface InfoMessageRef {
  channelId: string;
  messageId: string;
}

/** Remembers the public info message of a tournament so the bot can keep it up to date. */
export async function setInfoMessage(db: DbOrTransaction, tournamentId: string, infoMessage: InfoMessageRef): Promise<void> {
  await db
    .update(tournaments)
    .set({ state: sql`${tournaments.state} || ${JSON.stringify({ infoMessage })}::jsonb` })
    .where(eq(tournaments.id, tournamentId));
}

export function infoMessageOf(tournament: Tournament): InfoMessageRef | null {
  const infoMessage = tournament.state.infoMessage as Partial<InfoMessageRef> | undefined;
  return infoMessage && typeof infoMessage.channelId === 'string' && typeof infoMessage.messageId === 'string' ? { channelId: infoMessage.channelId, messageId: infoMessage.messageId } : null;
}

export async function requireTournament(db: DbOrTransaction, guildId: string, id: string): Promise<Tournament> {
  const tournament = await getTournament(db, guildId, id);
  if (!tournament) throw new NotFoundError('Tournoi introuvable.');
  return tournament;
}

// ─── Start & bracket generation ────────────────────────────────────────────

function shuffle<T>(items: T[]): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex]!, shuffled[index]!];
  }
  return shuffled;
}

/** Persists planned matches, assigning numbers and resolving pointer keys to ids. */
async function insertPlanned(transaction: Transaction, tournament: Tournament, planned: PlannedMatch[], startNumber: number, now: Date): Promise<Match[]> {
  const sorted = sortPlanned(planned);
  const idsByKey = new Map<string, string>(sorted.map((plannedMatch) => [plannedMatch.key, crypto.randomUUID()]));
  const finalKeys = new Set(sorted.filter((plannedMatch) => !plannedMatch.next && (plannedMatch.stage === 'main' || plannedMatch.stage === 'playoff' || plannedMatch.stage === 'grand_final' || plannedMatch.stage === 'grand_final_reset')).map((plannedMatch) => plannedMatch.key));
  const rows: NewMatch[] = sorted.map((plannedMatch, index) => ({
    id: idsByKey.get(plannedMatch.key)!,
    guildId: tournament.guildId,
    tournamentId: tournament.id,
    kind: 'tournament',
    game: tournament.game,
    number: startNumber + index,
    stage: plannedMatch.stage,
    round: plannedMatch.round,
    position: plannedMatch.position,
    groupIndex: plannedMatch.groupIndex,
    bestOf: finalKeys.has(plannedMatch.key) && tournament.finalBestOf ? tournament.finalBestOf : tournament.bestOf,
    team1Id: plannedMatch.team1,
    team2Id: plannedMatch.team2,
    nextMatchId: plannedMatch.next ? idsByKey.get(plannedMatch.next.key)! : null,
    nextSlot: plannedMatch.next?.slot ?? null,
    loserNextMatchId: plannedMatch.loserNext ? idsByKey.get(plannedMatch.loserNext.key)! : null,
    loserNextSlot: plannedMatch.loserNext?.slot ?? null,
    ...(plannedMatch.bye
      ? { status: 'completed' as const, winnerId: plannedMatch.team1, completedAt: now }
      : { status: plannedMatch.team1 && plannedMatch.team2 ? ('ready' as const) : ('pending' as const) }),
  }));
  if (rows.length === 0) return [];
  return transaction.insert(matches).values(rows).returning();
}

export type Seeding = 'registration' | 'random' | 'stats';

/**
 * Strength used for "stats" seeding, from recorded results on the tournament's game:
 * smoothed win rate (wins+1)/(played+2), so a 1-0 newcomer does not outrank a 30-10 team,
 * plus a small bonus per title. Ties are broken at random.
 */
export async function teamStrength(db: DbOrTransaction, guildId: string, teamId: string, game: string): Promise<number> {
  const stats = await teamStats(db, guildId, teamId, { game });
  return (stats.wins + 1) / (stats.played + 2) + 0.02 * stats.titles;
}

async function seedByStrength(db: DbOrTransaction, tournament: Tournament, entries: EntryWithTeam[]): Promise<EntryWithTeam[]> {
  const scored = await Promise.all(shuffle(entries).map(async (entry) => ({ entry, score: await teamStrength(db, tournament.guildId, entry.teamId, tournament.game) })));
  // Strongest first: brackets put top seeds apart, and groups are filled in a snake (1-8, 2-7…) so pools are balanced.
  return scored.sort((first, second) => second.score - first.score).map((scoredEntry) => scoredEntry.entry);
}

export async function startTournament(db: DbOrTransaction, actor: Actor, tournamentId: string, seeding: Seeding = 'registration'): Promise<{ tournament: Tournament; matches: Match[] }> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent lancer un tournoi.');
  return db.transaction(async (transaction) => {
    const [tournament] = await transaction.select().from(tournaments).where(and(eq(tournaments.guildId, actor.guildId), eq(tournaments.id, tournamentId))).for('update');
    if (!tournament) throw new NotFoundError('Tournoi introuvable.');
    if (tournament.status !== 'registration') throw new ConflictError('Ce tournoi a déjà été lancé ou est terminé.');
    let entries = await listEntries(transaction, tournament.id, ['approved']);
    if (entries.length < 2) throw new UserError('Il faut au moins 2 équipes validées pour lancer le tournoi.');
    if (seeding === 'random') entries = shuffle(entries);
    if (seeding === 'stats') entries = await seedByStrength(transaction, tournament, entries);
    const seeded = entries.map((entry) => entry.team.id);
    for (const [index, entry] of entries.entries()) await transaction.update(tournamentEntries).set({ seed: index + 1 }).where(eq(tournamentEntries.id, entry.id));
    // Pending registrations are closed with the start.
    await transaction.update(tournamentEntries).set({ status: 'rejected' }).where(and(eq(tournamentEntries.tournamentId, tournament.id), eq(tournamentEntries.status, 'pending')));

    let planned: PlannedMatch[];
    const state: Record<string, unknown> = {};
    switch (tournament.format) {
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
        const rounds = tournament.swissRounds ?? defaultSwissRounds(seeded.length);
        if (rounds >= seeded.length) throw new UserError(`Trop de rondes suisses (${rounds}) pour ${seeded.length} équipes.`);
        state.swissRounds = rounds;
        state.currentRound = 1;
        planned = planSwissRound(1, pairSwissRound(seeded, []));
        break;
      }
      case 'group_stage':
      case 'groups_playoffs': {
        const groupCount = tournament.groupCount ?? 2;
        if (seeded.length < groupCount * 2) throw new UserError(`Il faut au moins ${groupCount * 2} équipes pour ${groupCount} groupes.`);
        const groupPlan = planGroups(seeded, groupCount);
        for (const [groupIndex, groupTeamIds] of groupPlan.groups.entries()) {
          await transaction.update(tournamentEntries).set({ groupIndex }).where(and(eq(tournamentEntries.tournamentId, tournament.id), inArray(tournamentEntries.teamId, groupTeamIds)));
        }
        state.groups = groupPlan.groups;
        planned = groupPlan.matches;
        break;
      }
    }
    const now = new Date();
    const created = await insertPlanned(transaction, tournament, planned, 1, now);
    const [updated] = await transaction.update(tournaments).set({ status: 'ongoing', startedAt: now, state: { ...tournament.state, ...state } }).where(eq(tournaments.id, tournament.id)).returning();
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.start', targetType: 'tournament', targetId: tournament.id, data: { teams: seeded.length, matches: created.length, seeding } });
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

/** Points per round: 1-99, and at most Bo7 so the round picker state fits in Discord button ids. */
function validateRoundPoints(points: number | null | undefined, bestOf: number, finalBestOf: number | null): number | null {
  if (points === null || points === undefined) return null;
  intInRange(points, 'Points par manche', 1, MAX_ROUND_POINTS);
  if (Math.max(bestOf, finalBestOf ?? 0) > MAX_BEST_OF_WITH_POINTS) throw new UserError(`Le comptage des points est disponible jusqu’au Bo${MAX_BEST_OF_WITH_POINTS}.`);
  return points;
}

function validateScore(bestOf: number, score1: number, score2: number): 1 | 2 {
  intInRange(score1, 'Score équipe 1', 0, 99);
  intInRange(score2, 'Score équipe 2', 0, 99);
  if (score1 === score2) throw new UserError('Les égalités ne sont pas autorisées : il faut un vainqueur.');
  const winsNeeded = Math.ceil(bestOf / 2);
  if (bestOf > 1 && (Math.max(score1, score2) !== winsNeeded || score1 + score2 > bestOf)) {
    throw new UserError(`Score incohérent pour un Bo${bestOf} : le vainqueur doit avoir exactement ${winsNeeded} manche(s).`);
  }
  return score1 > score2 ? 1 : 2;
}

async function lockMatch(transaction: Transaction, guildId: string, matchId: string): Promise<Match> {
  const [match] = await transaction.select().from(matches).where(and(eq(matches.guildId, guildId), eq(matches.id, matchId))).for('update');
  if (!match) throw new NotFoundError('Match introuvable.');
  return match;
}

async function actorTeamInMatch(db: DbOrTransaction, actor: Actor, match: Match): Promise<string | null> {
  for (const teamId of [match.team1Id, match.team2Id]) {
    if (!teamId) continue;
    const roles = await rolesInTeam(db, actor.guildId, teamId, actor.userId);
    if (roles.includes('captain') || roles.includes('manager')) return teamId;
  }
  return null;
}

/** Whether the actor may report this match's score (organizer, or captain/manager of one of the two teams). */
export async function canReportMatch(db: DbOrTransaction, actor: Actor, match: Match): Promise<boolean> {
  return isOrganizer(actor) || (await actorTeamInMatch(db, actor, match)) !== null;
}

/**
 * Declares a score.
 *  - Organizer: the result is validated immediately.
 *  - Captain/manager of a team: the score is recorded as "reported" and the opponent must
 *    confirm it. If the opponent reports the same score, it is validated automatically.
 * `roundScores` (optional) carries the points of every round when reported point by point.
 */
export async function reportResult(
  db: DbOrTransaction,
  actor: Actor,
  matchId: string,
  score1: number,
  score2: number,
  roundScores?: RoundPoints[],
): Promise<{ status: 'validated'; progress: ProgressReport } | { status: 'reported'; match: Match } | { status: 'disputed'; match: Match }> {
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    if (match.status !== 'ready' && match.status !== 'reported') throw new ConflictError(match.status === 'completed' ? 'Ce match est déjà validé. Un organisateur peut corriger le score avec `/match correct`.' : 'Ce match ne peut pas encore être joué (adversaire inconnu).');
    const winnerSlot = validateScore(match.bestOf, score1, score2);
    if (roundScores) assertRoundScoresMatch(roundScores, score1, score2);
    if (isOrganizer(actor)) {
      const progress = await completeMatch(transaction, match, { winnerSlot, score1, score2, roundScores, forfeit: false, validatedBy: actor.userId });
      await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.validate', targetType: 'match', targetId: match.id, data: { score1, score2 } });
      return { status: 'validated' as const, progress };
    }
    const teamId = await actorTeamInMatch(transaction, actor, match);
    if (!teamId) throw new PermissionError('Seuls les capitaines/managers des deux équipes ou un organisateur peuvent déclarer ce score.');
    if (match.status === 'reported' && match.reportedByTeamId && match.reportedByTeamId !== teamId) {
      if (match.reportedScore1 === score1 && match.reportedScore2 === score2) {
        const progress = await completeMatch(transaction, match, { winnerSlot, score1, score2, roundScores: roundScores ?? match.reportedRoundScores, forfeit: false, validatedBy: actor.userId });
        await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.confirm', targetType: 'match', targetId: match.id, data: { score1, score2 } });
        return { status: 'validated' as const, progress };
      }
      await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.dispute', targetType: 'match', targetId: match.id, data: { reported: [match.reportedScore1, match.reportedScore2], counter: [score1, score2] } });
      return { status: 'disputed' as const, match };
    }
    const [updated] = await transaction
      .update(matches)
      .set({ status: 'reported', reportedBy: actor.userId, reportedByTeamId: teamId, reportedScore1: score1, reportedScore2: score2, reportedRoundScores: roundScores ?? null, reportedAt: new Date() })
      .where(eq(matches.id, match.id))
      .returning();
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.report', targetType: 'match', targetId: match.id, data: { score1, score2 } });
    return { status: 'reported' as const, match: updated! };
  });
}

/** Confirms a reported score (opponent captain/manager or organizer). */
export async function confirmResult(db: DbOrTransaction, actor: Actor, matchId: string): Promise<ProgressReport> {
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    if (match.status !== 'reported' || match.reportedScore1 === null || match.reportedScore2 === null) throw new ConflictError('Aucun score en attente de confirmation pour ce match.');
    if (!isOrganizer(actor)) {
      const teamId = await actorTeamInMatch(transaction, actor, match);
      if (!teamId) throw new PermissionError('Seul le capitaine adverse ou un organisateur peut confirmer.');
      if (teamId === match.reportedByTeamId) throw new PermissionError('Le score doit être confirmé par l’équipe adverse.');
    }
    const progress = await completeMatch(transaction, match, {
      winnerSlot: match.reportedScore1 > match.reportedScore2 ? 1 : 2,
      score1: match.reportedScore1,
      score2: match.reportedScore2,
      roundScores: match.reportedRoundScores,
      forfeit: false,
      validatedBy: actor.userId,
    });
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.confirm', targetType: 'match', targetId: match.id });
    return progress;
  });
}

/** Rejects a reported score: the match goes back to "ready" and organizers arbitrate. */
export async function disputeResult(db: DbOrTransaction, actor: Actor, matchId: string): Promise<Match> {
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    if (match.status !== 'reported') throw new ConflictError('Aucun score en attente pour ce match.');
    if (!isOrganizer(actor)) {
      const teamId = await actorTeamInMatch(transaction, actor, match);
      if (!teamId || teamId === match.reportedByTeamId) throw new PermissionError('Seul le capitaine adverse ou un organisateur peut contester.');
    }
    const [updated] = await transaction
      .update(matches)
      .set({ status: 'ready', reportedBy: null, reportedByTeamId: null, reportedScore1: null, reportedScore2: null, reportedRoundScores: null, reportedAt: null })
      .where(eq(matches.id, match.id))
      .returning();
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.dispute', targetType: 'match', targetId: match.id, data: { reported: [match.reportedScore1, match.reportedScore2] } });
    return updated!;
  });
}

/** Declares a forfeit. Organizers for any team; captains/managers for their own team. */
export async function declareForfeit(db: DbOrTransaction, actor: Actor, matchId: string, forfeitingTeamId: string): Promise<ProgressReport> {
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    if (match.status !== 'ready' && match.status !== 'reported') throw new ConflictError('Ce match n’est pas en cours.');
    if (forfeitingTeamId !== match.team1Id && forfeitingTeamId !== match.team2Id) throw new UserError('Cette équipe ne joue pas ce match.');
    if (!isOrganizer(actor)) {
      const roles = await rolesInTeam(transaction, actor.guildId, forfeitingTeamId, actor.userId);
      if (!roles.includes('captain') && !roles.includes('manager')) throw new PermissionError('Seul un organisateur, ou le capitaine de l’équipe concernée, peut déclarer forfait.');
    }
    const progress = await completeMatch(transaction, match, { winnerSlot: forfeitingTeamId === match.team1Id ? 2 : 1, score1: null, score2: null, forfeit: true, validatedBy: actor.userId });
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.forfeit', targetType: 'match', targetId: match.id, data: { team: forfeitingTeamId } });
    return progress;
  });
}

/** Disqualifies a team: every open match it plays (now or later) is forfeited. */
export async function disqualifyTeam(db: DbOrTransaction, actor: Actor, tournamentId: string, teamId: string): Promise<ProgressReport[]> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent disqualifier une équipe.');
  return db.transaction(async (transaction) => {
    const tournament = await requireTournament(transaction, actor.guildId, tournamentId);
    if (tournament.status !== 'ongoing') throw new UserError('Le tournoi n’est pas en cours.');
    const disqualified = await transaction
      .update(tournamentEntries)
      .set({ status: 'disqualified' })
      .where(and(eq(tournamentEntries.tournamentId, tournament.id), eq(tournamentEntries.teamId, teamId), eq(tournamentEntries.status, 'approved')))
      .returning();
    if (disqualified.length === 0) throw new NotFoundError('Cette équipe ne participe pas (ou plus) au tournoi.');
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.disqualify', targetType: 'tournament', targetId: tournament.id, data: { team: teamId } });
    return forfeitDisqualified(transaction, tournament.id, actor.userId);
  });
}

/** Forfeits every playable match involving a disqualified team (repeats until stable). */
async function forfeitDisqualified(transaction: Transaction, tournamentId: string, actorId: string): Promise<ProgressReport[]> {
  const reports: ProgressReport[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const disqualifiedEntries = await transaction.select({ teamId: tournamentEntries.teamId }).from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, tournamentId), eq(tournamentEntries.status, 'disqualified')));
    if (disqualifiedEntries.length === 0) break;
    const disqualifiedIds = disqualifiedEntries.map((entry) => entry.teamId);
    const [match] = await transaction
      .select()
      .from(matches)
      .where(and(eq(matches.tournamentId, tournamentId), inArray(matches.status, ['ready', 'reported']), or(inArray(matches.team1Id, disqualifiedIds), inArray(matches.team2Id, disqualifiedIds))))
      .orderBy(asc(matches.number))
      .limit(1)
      .for('update');
    if (!match) break;
    const team1Disqualified = disqualifiedIds.includes(match.team1Id!);
    const team2Disqualified = disqualifiedIds.includes(match.team2Id!);
    // Both disqualified: team1 is arbitrarily advanced as a forfeit winner to keep the bracket moving.
    const winnerSlot = team1Disqualified && !team2Disqualified ? 2 : 1;
    reports.push(await completeMatch(transaction, match, { winnerSlot, score1: null, score2: null, forfeit: true, validatedBy: actorId }, { skipDqCheck: true }));
  }
  return reports;
}

interface CompleteInput {
  winnerSlot: 1 | 2;
  score1: number | null;
  score2: number | null;
  forfeit: boolean;
  validatedBy: string;
  /** Points of every round (round picker in points mode); null otherwise. */
  roundScores?: RoundPoints[] | null;
}

/** Validates a match, snapshots lineups, advances teams and moves the tournament forward. */
async function completeMatch(transaction: Transaction, match: Match, input: CompleteInput, options: { skipDqCheck?: boolean } = {}): Promise<ProgressReport> {
  if (!match.team1Id || !match.team2Id) throw new ConflictError('Ce match n’a pas encore ses deux équipes.');
  const winnerId = input.winnerSlot === 1 ? match.team1Id : match.team2Id;
  const loserId = input.winnerSlot === 1 ? match.team2Id : match.team1Id;
  const now = new Date();
  const [done] = await transaction
    .update(matches)
    .set({ status: 'completed', winnerId, loserId, score1: input.score1, score2: input.score2, roundScores: input.roundScores ?? null, reportedRoundScores: null, forfeit: input.forfeit, validatedBy: input.validatedBy, completedAt: now })
    .where(eq(matches.id, match.id))
    .returning();
  const awardsGranted: Award[] = [];
  if (!input.forfeit) {
    await snapshotLineups(transaction, done!);
    awardsGranted.push(...(await evaluateMatchAwards(transaction, match.guildId, match.id)));
  }
  const readyMatches: Match[] = [];
  if (match.nextMatchId && match.nextSlot) readyMatches.push(...(await fillSlot(transaction, match.nextMatchId, match.nextSlot as 1 | 2, winnerId)));
  if (match.loserNextMatchId && match.loserNextSlot) readyMatches.push(...(await fillSlot(transaction, match.loserNextMatchId, match.loserNextSlot as 1 | 2, loserId)));

  const report: ProgressReport = { match: done!, readyMatches, awards: awardsGranted };
  if (match.tournamentId) {
    if (match.stage === 'grand_final') {
      const [reset] = await transaction.select().from(matches).where(and(eq(matches.tournamentId, match.tournamentId), eq(matches.stage, 'grand_final_reset')));
      if (reset) {
        if (input.winnerSlot === 2) {
          const [resetMatch] = await transaction.update(matches).set({ team1Id: match.team1Id, team2Id: match.team2Id, status: 'ready' }).where(eq(matches.id, reset.id)).returning();
          readyMatches.push(resetMatch!);
        } else {
          await transaction.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, reset.id));
        }
      }
    }
    await advanceTournament(transaction, match.tournamentId, report);
    if (!options.skipDqCheck && !report.completed) {
      const more = await forfeitDisqualified(transaction, match.tournamentId, input.validatedBy);
      for (const extraReport of more) {
        report.readyMatches.push(...extraReport.readyMatches);
        report.awards.push(...extraReport.awards);
        if (extraReport.newRound) report.newRound = extraReport.newRound;
        if (extraReport.completed) report.completed = extraReport.completed;
      }
    }
    report.readyMatches = report.readyMatches.filter((readyMatch, index, all) => all.findIndex((other) => other.id === readyMatch.id) === index);
  }
  return report;
}

async function fillSlot(transaction: Transaction, matchId: string, slot: 1 | 2, teamId: string): Promise<Match[]> {
  const [next] = await transaction.select().from(matches).where(eq(matches.id, matchId)).for('update');
  if (!next) return [];
  const team1Id = slot === 1 ? teamId : next.team1Id;
  const team2Id = slot === 2 ? teamId : next.team2Id;
  const status = team1Id && team2Id ? 'ready' : 'pending';
  const [updated] = await transaction.update(matches).set({ team1Id, team2Id, status }).where(eq(matches.id, matchId)).returning();
  return status === 'ready' ? [updated!] : [];
}

/** Starters (captain + players) of each team at validation time. */
async function snapshotLineups(transaction: Transaction, match: Match): Promise<void> {
  await transaction.delete(matchParticipants).where(eq(matchParticipants.matchId, match.id));
  for (const teamId of [match.team1Id!, match.team2Id!]) {
    const lineup = await transaction
      .select({ playerId: teamMembers.playerId, role: teamMembers.role })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt), inArray(teamMembers.role, ['captain', 'player'])));
    if (lineup.length === 0) continue;
    await transaction
      .insert(matchParticipants)
      .values(lineup.map((member) => ({ guildId: match.guildId, matchId: match.id, teamId, playerId: member.playerId, wasCaptain: member.role === 'captain', won: match.winnerId === teamId })))
      .onConflictDoNothing();
  }
}

async function teamIdsOf(transaction: DbOrTransaction, tournamentId: string): Promise<string[]> {
  const rows = await transaction
    .select({ teamId: tournamentEntries.teamId })
    .from(tournamentEntries)
    .where(and(eq(tournamentEntries.tournamentId, tournamentId), inArray(tournamentEntries.status, ['approved', 'disqualified'])))
    .orderBy(sql`${tournamentEntries.seed} asc nulls last`);
  return rows.map((row) => row.teamId);
}

export async function computeTournamentStandings(db: DbOrTransaction, tournament: Tournament, stage?: 'group' | 'swiss'): Promise<{ groupIndex: number | null; standings: Standing[] }[]> {
  const tournamentMatches = await listMatches(db, tournament.id);
  const teamIds = await teamIdsOf(db, tournament.id);
  if (tournament.format === 'group_stage' || tournament.format === 'groups_playoffs') {
    const groups = (tournament.state.groups as string[][] | undefined) ?? [teamIds];
    return groups.map((groupTeamIds, groupIndex) => ({ groupIndex, standings: computeStandings(groupTeamIds, tournamentMatches.filter((match) => match.stage === 'group' && match.groupIndex === groupIndex)) }));
  }
  const relevant = tournamentMatches.filter((match) => !stage || match.stage === stage);
  return [{ groupIndex: null, standings: computeStandings(teamIds, relevant, { swiss: tournament.format === 'swiss' }) }];
}

async function advanceTournament(transaction: Transaction, tournamentId: string, report: ProgressReport): Promise<void> {
  const [tournament] = await transaction.select().from(tournaments).where(eq(tournaments.id, tournamentId)).for('update');
  if (!tournament || tournament.status !== 'ongoing') return;
  const tournamentMatches = await listMatches(transaction, tournament.id);
  const open = (list: Match[]) => list.some((match) => match.status === 'pending' || match.status === 'ready' || match.status === 'reported');
  const now = new Date();

  const finish = async (winnerId: string, runnerUpId: string | null) => {
    const [updated] = await transaction.update(tournaments).set({ status: 'completed', completedAt: now, winnerTeamId: winnerId, runnerUpTeamId: runnerUpId }).where(eq(tournaments.id, tournament.id)).returning();
    report.completed = { tournament: updated!, winnerId, runnerUpId };
    report.awards.push(...(await grantTournamentAwards(transaction, updated!, tournamentMatches, winnerId, runnerUpId)));
  };

  switch (tournament.format) {
    case 'single_elimination':
    case 'double_elimination': {
      if (open(tournamentMatches)) return;
      const finalMatch =
        tournament.format === 'double_elimination'
          ? (tournamentMatches.find((match) => match.stage === 'grand_final_reset' && match.status === 'completed') ?? tournamentMatches.find((match) => match.stage === 'grand_final'))
          : tournamentMatches.find((match) => match.stage === 'main' && !match.nextMatchId);
      if (finalMatch?.winnerId) await finish(finalMatch.winnerId, finalMatch.loserId);
      return;
    }
    case 'round_robin':
    case 'group_stage': {
      if (open(tournamentMatches)) return;
      const tables = await computeTournamentStandings(transaction, tournament);
      if (tables.length === 1) {
        const standings = tables[0]!.standings;
        await finish(standings[0]!.teamId, standings[1]?.teamId ?? null);
      } else {
        // Several groups without playoffs: the best group winner overall takes the title.
        const leaders = computeStandings(tables.map((table) => table.standings[0]!.teamId), tournamentMatches.filter((match) => match.stage === 'group'));
        const firsts = tables.map((table) => table.standings[0]!).sort((first, second) => second.wins - first.wins || second.diff - first.diff || leaders.findIndex((leader) => leader.teamId === first.teamId) - leaders.findIndex((leader) => leader.teamId === second.teamId));
        await finish(firsts[0]!.teamId, firsts[1]?.teamId ?? null);
      }
      return;
    }
    case 'groups_playoffs': {
      const groupMatches = tournamentMatches.filter((match) => match.stage === 'group');
      const playoffMatches = tournamentMatches.filter((match) => match.stage === 'playoff');
      if (playoffMatches.length === 0) {
        if (open(groupMatches)) return;
        const tables = await computeTournamentStandings(transaction, tournament);
        const seeds = playoffSeeding(tables.map((table) => table.standings), tournament.advancePerGroup ?? 2);
        const disqualifiedIds = new Set((await transaction.select({ teamId: tournamentEntries.teamId }).from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, tournament.id), eq(tournamentEntries.status, 'disqualified')))).map((entry) => entry.teamId));
        const qualified = seeds.filter((teamId) => !disqualifiedIds.has(teamId));
        if (qualified.length < 2) {
          await finish(qualified[0] ?? seeds[0]!, null);
          return;
        }
        const created = await insertPlanned(transaction, tournament, planSingleElimination(qualified, 'playoff'), tournamentMatches.length + 1, now);
        await transaction.update(tournaments).set({ state: { ...tournament.state, playoffs: true } }).where(eq(tournaments.id, tournament.id));
        report.newRound = { stage: 'playoff', round: 1, matches: created.filter((match) => match.status === 'ready') };
        return;
      }
      if (open(playoffMatches)) return;
      const final = playoffMatches.find((match) => !match.nextMatchId);
      if (final?.winnerId) await finish(final.winnerId, final.loserId);
      return;
    }
    case 'swiss': {
      if (open(tournamentMatches)) return;
      const totalRounds = Number(tournament.state.swissRounds ?? tournament.swissRounds ?? defaultSwissRounds((await teamIdsOf(transaction, tournament.id)).length));
      const current = Number(tournament.state.currentRound ?? 1);
      const [table] = await computeTournamentStandings(transaction, tournament);
      const standings = table!.standings;
      if (current >= totalRounds) {
        await finish(standings[0]!.teamId, standings[1]?.teamId ?? null);
        return;
      }
      const disqualifiedIds = new Set((await transaction.select({ teamId: tournamentEntries.teamId }).from(tournamentEntries).where(and(eq(tournamentEntries.tournamentId, tournament.id), eq(tournamentEntries.status, 'disqualified')))).map((entry) => entry.teamId));
      const ranked = standings.map((standing) => standing.teamId).filter((id) => !disqualifiedIds.has(id));
      if (ranked.length < 2) {
        await finish(standings[0]!.teamId, standings[1]?.teamId ?? null);
        return;
      }
      const next = current + 1;
      const created = await insertPlanned(transaction, tournament, planSwissRound(next, pairSwissRound(ranked, tournamentMatches)), tournamentMatches.length + 1, now);
      await transaction.update(tournaments).set({ state: { ...tournament.state, currentRound: next } }).where(eq(tournaments.id, tournament.id));
      report.newRound = { stage: 'swiss', round: next, matches: created.filter((match) => match.status === 'ready') };
      return;
    }
  }
}

/** Champion / finalist / undefeated awards for the teams and the players who played. */
async function grantTournamentAwards(transaction: Transaction, tournament: Tournament, tournamentMatches: Match[], winnerId: string, runnerUpId: string | null): Promise<Award[]> {
  const granted: Award[] = [];
  const playersOf = async (teamId: string) => {
    const rows = await transaction
      .selectDistinct({ playerId: matchParticipants.playerId })
      .from(matchParticipants)
      .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
      .where(and(eq(matches.tournamentId, tournament.id), eq(matchParticipants.teamId, teamId)));
    return rows.map((row) => row.playerId);
  };
  const give = async (code: string, teamId: string) => {
    const teamAward = await grantAward(transaction, { guildId: tournament.guildId, code, teamId, tournamentId: tournament.id, dedupeKey: `${code}:${tournament.id}:team:${teamId}` });
    if (teamAward) granted.push(teamAward);
    for (const playerId of await playersOf(teamId)) {
      const playerAward = await grantAward(transaction, { guildId: tournament.guildId, code, playerId, teamId, tournamentId: tournament.id, dedupeKey: `${code}:${tournament.id}:player:${playerId}` });
      if (playerAward) granted.push(playerAward);
    }
  };
  await give('CHAMPION', winnerId);
  if (runnerUpId) await give('FINALIST', runnerUpId);
  const lost = tournamentMatches.some((match) => match.status === 'completed' && match.loserId === winnerId);
  const played = tournamentMatches.some((match) => match.status === 'completed' && match.winnerId === winnerId && match.team2Id);
  if (!lost && played) await give('UNDEFEATED', winnerId);
  return granted;
}

// ─── Corrections & administration ──────────────────────────────────────────

/**
 * Corrects a validated result. Allowed while no match depending on it has been played
 * (and, for league formats, while the next phase has not been generated).
 */
/** Throws unless a validated match can still be changed; resets the grand-final rematch if needed. */
async function prepareCorrection(transaction: Transaction, actor: Actor, match: Match): Promise<void> {
  if (match.status !== 'completed' || !match.team1Id || !match.team2Id) throw new ConflictError('Seul un match validé (avec deux équipes) peut être corrigé.');
  if (match.tournamentId) {
    const tournament = await requireTournament(transaction, actor.guildId, match.tournamentId);
    if (tournament.status !== 'ongoing') throw new ConflictError('Le tournoi est terminé : ses résultats sont figés.');
    for (const dependentId of [match.nextMatchId, match.loserNextMatchId]) {
      if (!dependentId) continue;
      const [dependent] = await transaction.select().from(matches).where(eq(matches.id, dependentId));
      if (dependent && (dependent.status === 'completed' || dependent.status === 'reported')) throw new ConflictError(`Impossible : le match suivant (#${dependent.number}) a déjà été joué.`);
    }
    if (match.stage === 'grand_final') {
      const [reset] = await transaction.select().from(matches).where(and(eq(matches.tournamentId, tournament.id), eq(matches.stage, 'grand_final_reset')));
      if (reset && (reset.status === 'completed' || reset.status === 'reported')) throw new ConflictError('La revanche de la grande finale a déjà été jouée.');
      if (reset) await transaction.update(matches).set({ team1Id: null, team2Id: null, status: 'pending' }).where(eq(matches.id, reset.id));
    }
    if (match.stage === 'swiss' && match.round < Number(tournament.state.currentRound ?? 1)) throw new ConflictError('La ronde suivante a déjà été générée : ce résultat est figé.');
    if (match.stage === 'group' && tournament.state.playoffs) throw new ConflictError('Les playoffs ont déjà été générés : les résultats de groupes sont figés.');
  }
  await revokeMatchAwards(transaction, actor.guildId, match.id);
}

export async function correctResult(db: DbOrTransaction, actor: Actor, matchId: string, score1: number, score2: number): Promise<ProgressReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent corriger un résultat.');
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    await prepareCorrection(transaction, actor, match);
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.correct', targetType: 'match', targetId: match.id, data: { from: [match.score1, match.score2, match.forfeit], to: [score1, score2] } });
    const winnerSlot = validateScore(match.bestOf, score1, score2);
    return completeMatch(transaction, { ...match }, { winnerSlot, score1, score2, forfeit: false, validatedBy: actor.userId });
  });
}

/**
 * Live mode: an organizer designates the winner of a match with one click, without a score
 * (no score is invented: score columns stay empty). Works on a match to play, and also on an
 * already validated match to fix a misclick, as long as nothing depending on it was played.
 */
export async function setMatchWinner(db: DbOrTransaction, actor: Actor, matchId: string, winnerSlot: 1 | 2): Promise<ProgressReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs désignent les vainqueurs.');
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    if (match.status === 'completed') {
      await prepareCorrection(transaction, actor, match);
      await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.correct', targetType: 'match', targetId: match.id, data: { from: [match.winnerId], to: winnerSlot } });
    } else if (match.status === 'ready' || match.status === 'reported') {
      await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.validate', targetType: 'match', targetId: match.id, data: { winnerSlot } });
    } else {
      throw new ConflictError('Ce match ne peut pas encore être joué (adversaire inconnu).');
    }
    return completeMatch(transaction, match, { winnerSlot, score1: null, score2: null, forfeit: false, validatedBy: actor.userId });
  });
}

/** Schedules (or reschedules) a match. */
export async function scheduleMatch(db: DbOrTransaction, actor: Actor, matchId: string, scheduledAt: Date | null): Promise<Match> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs planifient les matchs.');
  const match = await getMatch(db, actor.guildId, matchId);
  if (match.status === 'completed' || match.status === 'cancelled') throw new ConflictError('Ce match est terminé.');
  const [row] = await db.update(matches).set({ scheduledAt }).where(eq(matches.id, match.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'match.schedule', targetType: 'match', targetId: match.id, data: { at: scheduledAt?.toISOString() ?? null } });
  return row!;
}

/** Organizer designates the MVP of a played match (must be in the recorded lineup). */
export async function setMatchMvp(db: DbOrTransaction, actor: Actor, matchId: string, userId: string): Promise<Award> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs désignent le MVP.');
  return db.transaction(async (transaction) => {
    const match = await lockMatch(transaction, actor.guildId, matchId);
    if (match.status !== 'completed' || match.forfeit) throw new ConflictError('Le MVP se désigne sur un match joué et validé.');
    const player = await getPlayerByUser(transaction, actor.guildId, userId);
    if (!player) throw new NotFoundError('Ce membre n’a pas de profil joueur.');
    const [inLineup] = await transaction.select().from(matchParticipants).where(and(eq(matchParticipants.matchId, match.id), eq(matchParticipants.playerId, player.id)));
    if (!inLineup) throw new UserError(`${player.competitiveName} ne figure pas dans la composition enregistrée de ce match.`);
    // One MVP per match: replace a previous designation.
    await transaction.delete(awards).where(and(eq(awards.matchId, match.id), eq(awards.code, 'MVP')));
    await transaction.update(matches).set({ mvpPlayerId: player.id }).where(eq(matches.id, match.id));
    const award = await grantAward(transaction, { guildId: actor.guildId, code: 'MVP', playerId: player.id, teamId: inLineup.teamId, matchId: match.id, tournamentId: match.tournamentId, awardedBy: actor.userId });
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.mvp', targetType: 'match', targetId: match.id, data: { player: player.userId } });
    return award!;
  });
}

export async function cancelTournament(db: DbOrTransaction, actor: Actor, tournamentId: string): Promise<Tournament> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent annuler un tournoi.');
  return db.transaction(async (transaction) => {
    const tournament = await requireTournament(transaction, actor.guildId, tournamentId);
    if (tournament.status === 'completed' || tournament.status === 'cancelled') throw new ConflictError('Ce tournoi est déjà terminé.');
    await transaction.update(matches).set({ status: 'cancelled' }).where(and(eq(matches.tournamentId, tournament.id), ne(matches.status, 'completed')));
    const [row] = await transaction.update(tournaments).set({ status: 'cancelled', completedAt: new Date() }).where(eq(tournaments.id, tournament.id)).returning();
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'tournament.cancel', targetType: 'tournament', targetId: tournament.id });
    return row!;
  });
}

/** Open matches a user can act on (as captain/manager), or all open matches for organizers. */
export async function openMatchesFor(db: DbOrTransaction, actor: Actor, tournamentId: string): Promise<Match[]> {
  const tournamentMatches = await db
    .select()
    .from(matches)
    .where(and(eq(matches.tournamentId, tournamentId), eq(matches.guildId, actor.guildId), inArray(matches.status, ['ready', 'reported'])))
    .orderBy(asc(matches.number));
  if (isOrganizer(actor)) return tournamentMatches;
  const actionable: Match[] = [];
  for (const match of tournamentMatches) if (await actorTeamInMatch(db, actor, match)) actionable.push(match);
  return actionable;
}

// ─── Standalone matches (scrims, friendlies) ───────────────────────────────

export async function recordStandaloneMatch(
  db: DbOrTransaction,
  actor: Actor,
  input: { team1Id: string; team2Id: string; score1: number; score2: number; kind: 'scrim' | 'friendly'; bestOf?: number; playedAt?: Date | null },
): Promise<ProgressReport> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs enregistrent les résultats officiels.');
  if (input.team1Id === input.team2Id) throw new UserError('Une équipe ne peut pas jouer contre elle-même.');
  const team1 = await requireTeam(db, actor.guildId, input.team1Id);
  const team2 = await requireTeam(db, actor.guildId, input.team2Id);
  if (team1.game.toLowerCase() !== team2.game.toLowerCase()) throw new UserError('Les deux équipes doivent jouer au même jeu.');
  const bestOf = validateBestOf(input.bestOf ?? 1, 'Format');
  const winnerSlot = validateScore(bestOf, input.score1, input.score2);
  return db.transaction(async (transaction) => {
    const [match] = await transaction
      .insert(matches)
      .values({ guildId: actor.guildId, kind: input.kind, game: team1.game, bestOf, team1Id: team1.id, team2Id: team2.id, status: 'ready', stage: 'main' })
      .returning();
    const report = await completeMatch(transaction, match!, { winnerSlot, score1: input.score1, score2: input.score2, forfeit: false, validatedBy: actor.userId });
    if (input.playedAt) {
      // Imported history keeps its real date.
      const [dated] = await transaction.update(matches).set({ completedAt: input.playedAt, createdAt: input.playedAt }).where(eq(matches.id, match!.id)).returning();
      report.match = dated!;
    }
    await audit(transaction, { guildId: actor.guildId, actorId: actor.userId, action: 'match.record', targetType: 'match', targetId: match!.id, data: { kind: input.kind, score: [input.score1, input.score2] } });
    return report;
  });
}

export async function teamNames(db: DbOrTransaction, ids: (string | null | undefined)[]): Promise<Map<string, Team>> {
  const list = [...new Set(ids.filter((id): id is string => !!id))];
  if (list.length === 0) return new Map();
  const rows = await db.select().from(teams).where(inArray(teams.id, list));
  return new Map(rows.map((team) => [team.id, team]));
}
