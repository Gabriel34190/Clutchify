import { and, eq, gte, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import { awards, matches, matchParticipants, players, teams, tournamentEntries, tournaments } from '../db/schema.js';

/**
 * Statistics are always derived from validated results (matches + recorded lineups +
 * awards). Nothing here is editable by hand and nothing is ever estimated.
 *
 * Rules:
 *  - Team W/L include forfeits; individual stats only count matches actually played
 *    (lineup snapshot), so forfeits and swiss byes are excluded.
 */
export interface StatsFilter {
  game?: string;
  tournamentId?: string;
  since?: Date;
}

export interface WinLoss {
  played: number;
  wins: number;
  losses: number;
  winRate: number | null;
}

export interface PlayerStats extends WinLoss {
  tournaments: number;
  titles: number;
  finals: number;
  mvps: number;
  captainPlayed: number;
  captainWins: number;
}

export interface TeamStats extends WinLoss {
  tournaments: number;
  titles: number;
  finals: number;
  scoreFor: number;
  scoreAgainst: number;
}

const rate = (wins: number, played: number) => (played > 0 ? Math.round((wins / played) * 1000) / 10 : null);

function matchFilters(filter: StatsFilter): SQL[] {
  const conditions: SQL[] = [eq(matches.status, 'completed'), isNotNull(matches.team1Id), isNotNull(matches.team2Id)];
  if (filter.game) conditions.push(sql`lower(${matches.game}) = lower(${filter.game})`);
  if (filter.tournamentId) conditions.push(eq(matches.tournamentId, filter.tournamentId));
  if (filter.since) conditions.push(gte(matches.completedAt, filter.since));
  return conditions;
}

function awardFilters(filter: StatsFilter): SQL[] {
  const conditions: SQL[] = [];
  if (filter.tournamentId) conditions.push(eq(awards.tournamentId, filter.tournamentId));
  if (filter.since) conditions.push(gte(awards.createdAt, filter.since));
  if (filter.game) conditions.push(sql`lower(coalesce(${tournaments.game}, ${matches.game})) = lower(${filter.game})`);
  return conditions;
}

export async function playerStats(db: DbOrTransaction, guildId: string, playerId: string, filter: StatsFilter = {}): Promise<PlayerStats> {
  const [matchTotals] = await db
    .select({
      played: sql<number>`count(*)::int`,
      wins: sql<number>`count(*) filter (where ${matchParticipants.won})::int`,
      tournaments: sql<number>`count(distinct ${matches.tournamentId})::int`,
      captainPlayed: sql<number>`count(*) filter (where ${matchParticipants.wasCaptain})::int`,
      captainWins: sql<number>`count(*) filter (where ${matchParticipants.wasCaptain} and ${matchParticipants.won})::int`,
    })
    .from(matchParticipants)
    .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
    .where(and(eq(matchParticipants.guildId, guildId), eq(matchParticipants.playerId, playerId), ...matchFilters(filter)));
  const [awardTotals] = await db
    .select({
      titles: sql<number>`count(*) filter (where ${awards.code} = 'CHAMPION')::int`,
      finals: sql<number>`count(*) filter (where ${awards.code} = 'FINALIST')::int`,
      mvps: sql<number>`count(*) filter (where ${awards.code} in ('MVP','TOURNAMENT_MVP'))::int`,
    })
    .from(awards)
    .leftJoin(tournaments, eq(tournaments.id, awards.tournamentId))
    .leftJoin(matches, eq(matches.id, awards.matchId))
    .where(and(eq(awards.guildId, guildId), eq(awards.playerId, playerId), ...awardFilters(filter)));
  const played = matchTotals?.played ?? 0;
  const wins = matchTotals?.wins ?? 0;
  return {
    played,
    wins,
    losses: played - wins,
    winRate: rate(wins, played),
    tournaments: matchTotals?.tournaments ?? 0,
    captainPlayed: matchTotals?.captainPlayed ?? 0,
    captainWins: matchTotals?.captainWins ?? 0,
    titles: awardTotals?.titles ?? 0,
    finals: awardTotals?.finals ?? 0,
    mvps: awardTotals?.mvps ?? 0,
  };
}

export async function teamStats(db: DbOrTransaction, guildId: string, teamId: string, filter: StatsFilter = {}): Promise<TeamStats> {
  const isTeam1 = sql`${matches.team1Id} = ${teamId}`;
  const [matchTotals] = await db
    .select({
      played: sql<number>`count(*)::int`,
      wins: sql<number>`count(*) filter (where ${matches.winnerId} = ${teamId})::int`,
      scoreFor: sql<number>`coalesce(sum(case when ${isTeam1} then ${matches.score1} else ${matches.score2} end), 0)::int`,
      scoreAgainst: sql<number>`coalesce(sum(case when ${isTeam1} then ${matches.score2} else ${matches.score1} end), 0)::int`,
    })
    .from(matches)
    .where(and(eq(matches.guildId, guildId), sql`(${matches.team1Id} = ${teamId} or ${matches.team2Id} = ${teamId})`, ...matchFilters(filter)));
  const tournamentConditions: SQL[] = [eq(tournamentEntries.teamId, teamId), inArray(tournamentEntries.status, ['approved', 'disqualified']), inArray(tournaments.status, ['ongoing', 'completed'])];
  if (filter.game) tournamentConditions.push(sql`lower(${tournaments.game}) = lower(${filter.game})`);
  if (filter.tournamentId) tournamentConditions.push(eq(tournaments.id, filter.tournamentId));
  if (filter.since) tournamentConditions.push(gte(tournaments.startedAt, filter.since));
  const [tournamentTotals] = await db
    .select({
      tournaments: sql<number>`count(*)::int`,
      titles: sql<number>`count(*) filter (where ${tournaments.winnerTeamId} = ${teamId})::int`,
      finals: sql<number>`count(*) filter (where ${tournaments.runnerUpTeamId} = ${teamId})::int`,
    })
    .from(tournamentEntries)
    .innerJoin(tournaments, eq(tournaments.id, tournamentEntries.tournamentId))
    .where(and(...tournamentConditions));
  const played = matchTotals?.played ?? 0;
  const wins = matchTotals?.wins ?? 0;
  return {
    played,
    wins,
    losses: played - wins,
    winRate: rate(wins, played),
    scoreFor: matchTotals?.scoreFor ?? 0,
    scoreAgainst: matchTotals?.scoreAgainst ?? 0,
    tournaments: tournamentTotals?.tournaments ?? 0,
    titles: tournamentTotals?.titles ?? 0,
    finals: tournamentTotals?.finals ?? 0,
  };
}

// ─── Leaderboards ──────────────────────────────────────────────────────────

export type LeaderboardKind = 'players' | 'teams' | 'captains' | 'titles' | 'team_titles' | 'mvp';

export interface LeaderboardRow {
  id: string;
  name: string;
  userId?: string;
  value: number;
  played?: number;
  wins?: number;
  winRate?: number | null;
}

export interface LeaderboardOptions extends StatsFilter {
  sort?: 'wins' | 'winrate';
  minMatches?: number;
  limit?: number;
}

export async function leaderboard(db: DbOrTransaction, guildId: string, kind: LeaderboardKind, options: LeaderboardOptions = {}): Promise<LeaderboardRow[]> {
  const limit = Math.min(options.limit ?? 10, 500);
  const minMatches = options.minMatches ?? (options.sort === 'winrate' ? 5 : 1);
  switch (kind) {
    case 'players':
    case 'captains': {
      const captainOnly = kind === 'captains' ? [eq(matchParticipants.wasCaptain, true)] : [];
      const wins = sql<number>`count(*) filter (where ${matchParticipants.won})::int`;
      const played = sql<number>`count(*)::int`;
      const winRate = sql<number>`(count(*) filter (where ${matchParticipants.won}))::float / count(*)`;
      const rows = await db
        .select({ id: players.id, name: players.competitiveName, userId: players.userId, wins, played })
        .from(matchParticipants)
        .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
        .innerJoin(players, eq(players.id, matchParticipants.playerId))
        .where(and(eq(matchParticipants.guildId, guildId), ...captainOnly, ...matchFilters(options)))
        .groupBy(players.id)
        .having(sql`count(*) >= ${minMatches}`)
        .orderBy(...(options.sort === 'winrate' ? [sql`${winRate} desc`, sql`${wins} desc`] : [sql`${wins} desc`, sql`${winRate} desc`]), players.competitiveName)
        .limit(limit);
      return rows.map((row) => ({ ...row, winRate: rate(row.wins, row.played), value: options.sort === 'winrate' ? rate(row.wins, row.played) ?? 0 : row.wins }));
    }
    case 'teams': {
      const sides = sql`(select ${matches.id} as match_id, ${matches.team1Id} as team_id, ${matches.winnerId} as winner_id from ${matches} where ${and(eq(matches.guildId, guildId), ...matchFilters(options))}
        union all
        select ${matches.id}, ${matches.team2Id}, ${matches.winnerId} from ${matches} where ${and(eq(matches.guildId, guildId), ...matchFilters(options))})`;
      const result = await db.execute<{ id: string; name: string; played: number; wins: number }>(sql`
        select team.id, team.name, count(*)::int as played, count(*) filter (where side.winner_id = side.team_id)::int as wins
        from ${sides} side join ${teams} team on team.id = side.team_id
        where team.deleted_at is null
        group by team.id, team.name
        having count(*) >= ${minMatches}
        order by ${options.sort === 'winrate' ? sql`(count(*) filter (where side.winner_id = side.team_id))::float / count(*) desc, wins desc` : sql`wins desc, (count(*) filter (where side.winner_id = side.team_id))::float / count(*) desc`}, team.name
        limit ${limit}`);
      const rows = (result as unknown as { rows: { id: string; name: string; played: number; wins: number }[] }).rows;
      return rows.map((row) => ({ ...row, winRate: rate(row.wins, row.played), value: options.sort === 'winrate' ? rate(row.wins, row.played) ?? 0 : row.wins }));
    }
    case 'titles':
    case 'mvp': {
      const codes = kind === 'titles' ? ['CHAMPION'] : ['MVP', 'TOURNAMENT_MVP'];
      const value = sql<number>`count(*)::int`;
      const rows = await db
        .select({ id: players.id, name: players.competitiveName, userId: players.userId, value })
        .from(awards)
        .innerJoin(players, eq(players.id, awards.playerId))
        .leftJoin(tournaments, eq(tournaments.id, awards.tournamentId))
        .leftJoin(matches, eq(matches.id, awards.matchId))
        .where(and(eq(awards.guildId, guildId), inArray(awards.code, codes), ...awardFilters(options)))
        .groupBy(players.id)
        .orderBy(sql`${value} desc`, players.competitiveName)
        .limit(limit);
      return rows;
    }
    case 'team_titles': {
      const conditions: SQL[] = [eq(tournaments.guildId, guildId), eq(tournaments.status, 'completed'), isNull(teams.deletedAt)];
      if (options.game) conditions.push(sql`lower(${tournaments.game}) = lower(${options.game})`);
      if (options.since) conditions.push(gte(tournaments.completedAt, options.since));
      if (options.tournamentId) conditions.push(eq(tournaments.id, options.tournamentId));
      const value = sql<number>`count(*)::int`;
      return db
        .select({ id: teams.id, name: teams.name, value })
        .from(tournaments)
        .innerJoin(teams, eq(teams.id, tournaments.winnerTeamId))
        .where(and(...conditions))
        .groupBy(teams.id)
        .orderBy(sql`${value} desc`, teams.name)
        .limit(limit);
    }
  }
}

/** Position of a team in the server ranking of its game (by wins, then win rate). */
export async function teamRank(db: DbOrTransaction, guildId: string, teamId: string, game: string): Promise<{ rank: number; of: number } | null> {
  const rows = await leaderboard(db, guildId, 'teams', { game, minMatches: 1, limit: 500 });
  const index = rows.findIndex((row) => row.id === teamId);
  if (index === -1) return null;
  return { rank: index + 1, of: rows.length };
}

export interface Honour {
  tournamentId: string;
  name: string;
  game: string;
  /** 1 = champion, 2 = finalist. */
  place: 1 | 2;
  completedAt: Date | null;
}

/** Tournaments a team won or finished second in, most recent first (from recorded results only). */
export async function teamHonours(db: DbOrTransaction, guildId: string, teamId: string): Promise<Honour[]> {
  const rows = await db
    .select({ id: tournaments.id, name: tournaments.name, game: tournaments.game, winner: tournaments.winnerTeamId, completedAt: tournaments.completedAt })
    .from(tournaments)
    .where(and(eq(tournaments.guildId, guildId), eq(tournaments.status, 'completed'), or(eq(tournaments.winnerTeamId, teamId), eq(tournaments.runnerUpTeamId, teamId))))
    .orderBy(sql`${tournaments.completedAt} desc nulls last`);
  return rows.map((row) => ({ tournamentId: row.id, name: row.name, game: row.game, place: row.winner === teamId ? 1 : 2, completedAt: row.completedAt }));
}
