import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { awards, matches, matchParticipants, mvpPolls, mvpVotes, players, teamMembers, tournamentEntries, type MvpPoll, type Player } from '../db/schema.js';
import { ConflictError, NotFoundError, UserError } from '../lib/errors.js';
import { audit } from './audit.js';
import { grantAward } from './awards.js';
import { assertLevel, Level, type Actor } from './permissions.js';
import { getMatch, requireTournament } from './tournaments.js';

/** Discord select menus hold at most 25 options. */
export const MAX_CANDIDATES = 25;

/**
 * Candidates for a tournament MVP: players who actually played (recorded lineups), most
 * matches first, then most wins. Falls back to the rosters of the registered teams.
 */
async function tournamentCandidates(db: DbOrTx, tournamentId: string): Promise<string[]> {
  const played = await db
    .select({ playerId: matchParticipants.playerId, n: sql<number>`count(*)::int`, w: sql<number>`count(*) filter (where ${matchParticipants.won})::int` })
    .from(matchParticipants)
    .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
    .where(eq(matches.tournamentId, tournamentId))
    .groupBy(matchParticipants.playerId)
    .orderBy(desc(sql`count(*)`), desc(sql`count(*) filter (where ${matchParticipants.won})`));
  if (played.length >= 2) return played.slice(0, MAX_CANDIDATES).map((p) => p.playerId);
  const roster = await db
    .selectDistinct({ playerId: teamMembers.playerId })
    .from(teamMembers)
    .innerJoin(tournamentEntries, eq(tournamentEntries.teamId, teamMembers.teamId))
    .where(and(eq(tournamentEntries.tournamentId, tournamentId), eq(tournamentEntries.status, 'approved'), sql`${teamMembers.leftAt} is null`, inArray(teamMembers.role, ['captain', 'player', 'substitute'])));
  return roster.slice(0, MAX_CANDIDATES).map((r) => r.playerId);
}

export interface OpenPollInput {
  tournamentId?: string | null;
  matchId?: string | null;
  /** Vote duration in hours (1 to 168). */
  hours: number;
}

/** Opens a community MVP vote for a tournament or one of its matches. */
export async function openMvpPoll(db: DbOrTx, actor: Actor, input: OpenPollInput): Promise<MvpPoll> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs lancent un vote MVP.');
  if (!Number.isInteger(input.hours) || input.hours < 1 || input.hours > 168) throw new UserError('Durée du vote : entre 1 et 168 heures.');
  let candidates: string[];
  let tournamentId: string | null = null;
  let matchId: string | null = null;
  if (input.matchId) {
    const m = await getMatch(db, actor.guildId, input.matchId);
    if (m.status !== 'completed' || m.forfeit) throw new ConflictError('Le vote MVP d’un match s’ouvre une fois le match joué et validé.');
    const lineup = await db.select({ playerId: matchParticipants.playerId }).from(matchParticipants).where(eq(matchParticipants.matchId, m.id));
    candidates = lineup.map((l) => l.playerId).slice(0, MAX_CANDIDATES);
    matchId = m.id;
    tournamentId = m.tournamentId;
  } else if (input.tournamentId) {
    const t = await requireTournament(db, actor.guildId, input.tournamentId);
    if (t.status === 'registration' || t.status === 'cancelled') throw new ConflictError('Le vote MVP s’ouvre une fois le tournoi lancé.');
    candidates = await tournamentCandidates(db, t.id);
    tournamentId = t.id;
  } else throw new UserError('Choisis un tournoi (et éventuellement un match).');
  if (candidates.length < 2) throw new UserError('Il faut au moins 2 joueurs avec un profil dans les compositions pour ouvrir un vote.');
  const [existing] = await db
    .select({ id: mvpPolls.id })
    .from(mvpPolls)
    .where(and(eq(mvpPolls.guildId, actor.guildId), eq(mvpPolls.status, 'open'), matchId ? eq(mvpPolls.matchId, matchId) : and(eq(mvpPolls.tournamentId, tournamentId!), sql`${mvpPolls.matchId} is null`)));
  if (existing) throw new ConflictError('Un vote MVP est déjà ouvert pour celui-ci.');
  const [poll] = await db
    .insert(mvpPolls)
    .values({ guildId: actor.guildId, tournamentId, matchId, candidates, closesAt: new Date(Date.now() + input.hours * 3_600_000), createdBy: actor.userId })
    .returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'mvp.poll_open', targetType: matchId ? 'match' : 'tournament', targetId: matchId ?? tournamentId ?? undefined, data: { candidates: candidates.length, hours: input.hours } });
  return poll!;
}

export async function getPoll(db: DbOrTx, guildId: string, pollId: string): Promise<MvpPoll> {
  if (!/^[0-9a-f-]{36}$/i.test(pollId)) throw new NotFoundError('Vote introuvable.');
  const [p] = await db.select().from(mvpPolls).where(and(eq(mvpPolls.guildId, guildId), eq(mvpPolls.id, pollId)));
  if (!p) throw new NotFoundError('Vote introuvable.');
  return p;
}

export async function setPollMessage(db: DbOrTx, pollId: string, channelId: string, messageId: string): Promise<void> {
  await db.update(mvpPolls).set({ channelId, messageId }).where(eq(mvpPolls.id, pollId));
}

export async function pollCandidates(db: DbOrTx, poll: MvpPoll): Promise<Player[]> {
  if (poll.candidates.length === 0) return [];
  const rows = await db.select().from(players).where(inArray(players.id, poll.candidates));
  const order = new Map(poll.candidates.map((id, i) => [id, i]));
  return rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/** One vote per member, which can be changed until the vote closes. Voting for yourself is not allowed. */
export async function castVote(db: DbOrTx, guildId: string, pollId: string, voterId: string, playerId: string): Promise<Player> {
  const poll = await getPoll(db, guildId, pollId);
  if (poll.status !== 'open' || poll.closesAt.getTime() <= Date.now()) throw new ConflictError('Ce vote est terminé.');
  if (!poll.candidates.includes(playerId)) throw new UserError('Ce joueur ne fait pas partie des nominés.');
  const [player] = await db.select().from(players).where(eq(players.id, playerId));
  if (!player) throw new NotFoundError('Ce joueur n’existe plus.');
  if (player.userId === voterId) throw new UserError('Tu ne peux pas voter pour toi-même 😉');
  await db
    .insert(mvpVotes)
    .values({ guildId, pollId, voterId, playerId })
    .onConflictDoUpdate({ target: [mvpVotes.pollId, mvpVotes.voterId], set: { playerId, createdAt: new Date() } });
  return player;
}

export interface PollTally {
  total: number;
  rows: { player: Player; votes: number }[];
}

/** Votes per nominee, most voted first (ties: whoever reached the score first). */
export async function tallyPoll(db: DbOrTx, poll: MvpPoll): Promise<PollTally> {
  const counts = await db
    .select({ playerId: mvpVotes.playerId, votes: sql<number>`count(*)::int`, last: sql<Date>`max(${mvpVotes.createdAt})` })
    .from(mvpVotes)
    .where(eq(mvpVotes.pollId, poll.id))
    .groupBy(mvpVotes.playerId)
    .orderBy(desc(sql`count(*)`), asc(sql`max(${mvpVotes.createdAt})`));
  const byId = new Map((await pollCandidates(db, poll)).map((p) => [p.id, p]));
  const rows = counts.filter((c) => byId.has(c.playerId)).map((c) => ({ player: byId.get(c.playerId)!, votes: c.votes }));
  return { total: rows.reduce((s, r) => s + r.votes, 0), rows };
}

export interface CloseResult {
  poll: MvpPoll;
  tally: PollTally;
  winner: Player | null;
  awarded: boolean;
}

/**
 * Closes a vote and crowns the most voted player: "MVP du tournoi" badge for a tournament
 * vote, match MVP for a match vote. `actor` is null when the scheduler closes it on time.
 */
export async function closeMvpPoll(db: DbOrTx, actor: Actor | null, guildId: string, pollId: string): Promise<CloseResult> {
  if (actor) assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs clôturent un vote.');
  return db.transaction(async (tx) => {
    const [poll] = await tx.select().from(mvpPolls).where(and(eq(mvpPolls.guildId, guildId), eq(mvpPolls.id, pollId))).for('update');
    if (!poll) throw new NotFoundError('Vote introuvable.');
    if (poll.status !== 'open') throw new ConflictError('Ce vote est déjà clôturé.');
    const tally = await tallyPoll(tx, poll);
    const winner = tally.rows[0]?.player ?? null;
    let awarded = false;
    if (winner) {
      const by = actor?.userId ?? poll.createdBy;
      if (poll.matchId) {
        const [lineup] = await tx.select().from(matchParticipants).where(and(eq(matchParticipants.matchId, poll.matchId), eq(matchParticipants.playerId, winner.id)));
        await tx.delete(awards).where(and(eq(awards.matchId, poll.matchId), eq(awards.code, 'MVP')));
        await tx.update(matches).set({ mvpPlayerId: winner.id }).where(eq(matches.id, poll.matchId));
        awarded = !!(await grantAward(tx, { guildId, code: 'MVP', playerId: winner.id, teamId: lineup?.teamId ?? null, matchId: poll.matchId, tournamentId: poll.tournamentId, awardedBy: by, note: 'Élu par la communauté' }));
      } else if (poll.tournamentId) {
        await tx.delete(awards).where(and(eq(awards.tournamentId, poll.tournamentId), eq(awards.code, 'TOURNAMENT_MVP')));
        awarded = !!(await grantAward(tx, { guildId, code: 'TOURNAMENT_MVP', playerId: winner.id, tournamentId: poll.tournamentId, awardedBy: by, note: 'Élu par la communauté', dedupeKey: `TOURNAMENT_MVP:${poll.tournamentId}` }));
      }
    }
    const [closed] = await tx.update(mvpPolls).set({ status: 'closed', closedAt: new Date(), winnerPlayerId: winner?.id ?? null }).where(eq(mvpPolls.id, poll.id)).returning();
    await audit(tx, { guildId, actorId: actor?.userId ?? null, action: 'mvp.poll_close', targetType: 'mvp_poll', targetId: poll.id, data: { votes: tally.total, winner: winner?.userId ?? null } });
    return { poll: closed!, tally, winner, awarded };
  });
}

export async function duePolls(db: DbOrTx, now = new Date()): Promise<MvpPoll[]> {
  return db.select().from(mvpPolls).where(and(eq(mvpPolls.status, 'open'), lte(mvpPolls.closesAt, now))).limit(50);
}

/** Most recent MVP vote of a tournament (for displays). */
export async function latestTournamentPoll(db: DbOrTx, tournamentId: string): Promise<MvpPoll | undefined> {
  const [p] = await db.select().from(mvpPolls).where(and(eq(mvpPolls.tournamentId, tournamentId), sql`${mvpPolls.matchId} is null`)).orderBy(desc(mvpPolls.createdAt)).limit(1);
  return p;
}
