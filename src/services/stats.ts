import { and, eq, gte, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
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

const rate = (w: number, p: number) => (p > 0 ? Math.round((w / p) * 1000) / 10 : null);

function matchFilters(f: StatsFilter): SQL[] {
  const c: SQL[] = [eq(matches.status, 'completed'), isNotNull(matches.team1Id), isNotNull(matches.team2Id)];
  if (f.game) c.push(sql`lower(${matches.game}) = lower(${f.game})`);
  if (f.tournamentId) c.push(eq(matches.tournamentId, f.tournamentId));
  if (f.since) c.push(gte(matches.completedAt, f.since));
  return c;
}

function awardFilters(f: StatsFilter): SQL[] {
  const c: SQL[] = [];
  if (f.tournamentId) c.push(eq(awards.tournamentId, f.tournamentId));
  if (f.since) c.push(gte(awards.createdAt, f.since));
  if (f.game) c.push(sql`lower(coalesce(${tournaments.game}, ${matches.game})) = lower(${f.game})`);
  return c;
}

export async function playerStats(db: DbOrTx, guildId: string, playerId: string, f: StatsFilter = {}): Promise<PlayerStats> {
  const [r] = await db
    .select({
      played: sql<number>`count(*)::int`,
      wins: sql<number>`count(*) filter (where ${matchParticipants.won})::int`,
      tournaments: sql<number>`count(distinct ${matches.tournamentId})::int`,
      captainPlayed: sql<number>`count(*) filter (where ${matchParticipants.wasCaptain})::int`,
      captainWins: sql<number>`count(*) filter (where ${matchParticipants.wasCaptain} and ${matchParticipants.won})::int`,
    })
    .from(matchParticipants)
    .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
    .where(and(eq(matchParticipants.guildId, guildId), eq(matchParticipants.playerId, playerId), ...matchFilters(f)));
  const [a] = await db
    .select({
      titles: sql<number>`count(*) filter (where ${awards.code} = 'CHAMPION')::int`,
      finals: sql<number>`count(*) filter (where ${awards.code} = 'FINALIST')::int`,
      mvps: sql<number>`count(*) filter (where ${awards.code} in ('MVP','TOURNAMENT_MVP'))::int`,
    })
    .from(awards)
    .leftJoin(tournaments, eq(tournaments.id, awards.tournamentId))
    .leftJoin(matches, eq(matches.id, awards.matchId))
    .where(and(eq(awards.guildId, guildId), eq(awards.playerId, playerId), ...awardFilters(f)));
  const played = r?.played ?? 0;
  const wins = r?.wins ?? 0;
  return {
    played,
    wins,
    losses: played - wins,
    winRate: rate(wins, played),
    tournaments: r?.tournaments ?? 0,
    captainPlayed: r?.captainPlayed ?? 0,
    captainWins: r?.captainWins ?? 0,
    titles: a?.titles ?? 0,
    finals: a?.finals ?? 0,
    mvps: a?.mvps ?? 0,
  };
}

export async function teamStats(db: DbOrTx, guildId: string, teamId: string, f: StatsFilter = {}): Promise<TeamStats> {
  const isT1 = sql`${matches.team1Id} = ${teamId}`;
  const [r] = await db
    .select({
      played: sql<number>`count(*)::int`,
      wins: sql<number>`count(*) filter (where ${matches.winnerId} = ${teamId})::int`,
      scoreFor: sql<number>`coalesce(sum(case when ${isT1} then ${matches.score1} else ${matches.score2} end), 0)::int`,
      scoreAgainst: sql<number>`coalesce(sum(case when ${isT1} then ${matches.score2} else ${matches.score1} end), 0)::int`,
    })
    .from(matches)
    .where(and(eq(matches.guildId, guildId), sql`(${matches.team1Id} = ${teamId} or ${matches.team2Id} = ${teamId})`, ...matchFilters(f)));
  const tConds: SQL[] = [eq(tournamentEntries.teamId, teamId), inArray(tournamentEntries.status, ['approved', 'disqualified']), inArray(tournaments.status, ['ongoing', 'completed'])];
  if (f.game) tConds.push(sql`lower(${tournaments.game}) = lower(${f.game})`);
  if (f.tournamentId) tConds.push(eq(tournaments.id, f.tournamentId));
  if (f.since) tConds.push(gte(tournaments.startedAt, f.since));
  const [t] = await db
    .select({
      tournaments: sql<number>`count(*)::int`,
      titles: sql<number>`count(*) filter (where ${tournaments.winnerTeamId} = ${teamId})::int`,
      finals: sql<number>`count(*) filter (where ${tournaments.runnerUpTeamId} = ${teamId})::int`,
    })
    .from(tournamentEntries)
    .innerJoin(tournaments, eq(tournaments.id, tournamentEntries.tournamentId))
    .where(and(...tConds));
  const played = r?.played ?? 0;
  const wins = r?.wins ?? 0;
  return {
    played,
    wins,
    losses: played - wins,
    winRate: rate(wins, played),
    scoreFor: r?.scoreFor ?? 0,
    scoreAgainst: r?.scoreAgainst ?? 0,
    tournaments: t?.tournaments ?? 0,
    titles: t?.titles ?? 0,
    finals: t?.finals ?? 0,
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

export async function leaderboard(db: DbOrTx, guildId: string, kind: LeaderboardKind, o: LeaderboardOptions = {}): Promise<LeaderboardRow[]> {
  const limit = Math.min(o.limit ?? 10, 500);
  const minMatches = o.minMatches ?? (o.sort === 'winrate' ? 5 : 1);
  switch (kind) {
    case 'players':
    case 'captains': {
      const capOnly = kind === 'captains' ? [eq(matchParticipants.wasCaptain, true)] : [];
      const wins = sql<number>`count(*) filter (where ${matchParticipants.won})::int`;
      const played = sql<number>`count(*)::int`;
      const wr = sql<number>`(count(*) filter (where ${matchParticipants.won}))::float / count(*)`;
      const rows = await db
        .select({ id: players.id, name: players.competitiveName, userId: players.userId, wins, played })
        .from(matchParticipants)
        .innerJoin(matches, eq(matches.id, matchParticipants.matchId))
        .innerJoin(players, eq(players.id, matchParticipants.playerId))
        .where(and(eq(matchParticipants.guildId, guildId), ...capOnly, ...matchFilters(o)))
        .groupBy(players.id)
        .having(sql`count(*) >= ${minMatches}`)
        .orderBy(...(o.sort === 'winrate' ? [sql`${wr} desc`, sql`${wins} desc`] : [sql`${wins} desc`, sql`${wr} desc`]), players.competitiveName)
        .limit(limit);
      return rows.map((r) => ({ ...r, winRate: rate(r.wins, r.played), value: o.sort === 'winrate' ? rate(r.wins, r.played) ?? 0 : r.wins }));
    }
    case 'teams': {
      const sides = sql`(select ${matches.id} as match_id, ${matches.team1Id} as team_id, ${matches.winnerId} as winner_id from ${matches} where ${and(eq(matches.guildId, guildId), ...matchFilters(o))}
        union all
        select ${matches.id}, ${matches.team2Id}, ${matches.winnerId} from ${matches} where ${and(eq(matches.guildId, guildId), ...matchFilters(o))})`;
      const res = await db.execute<{ id: string; name: string; played: number; wins: number }>(sql`
        select t.id, t.name, count(*)::int as played, count(*) filter (where s.winner_id = s.team_id)::int as wins
        from ${sides} s join ${teams} t on t.id = s.team_id
        where t.deleted_at is null
        group by t.id, t.name
        having count(*) >= ${minMatches}
        order by ${o.sort === 'winrate' ? sql`(count(*) filter (where s.winner_id = s.team_id))::float / count(*) desc, wins desc` : sql`wins desc, (count(*) filter (where s.winner_id = s.team_id))::float / count(*) desc`}, t.name
        limit ${limit}`);
      const rows = (res as unknown as { rows: { id: string; name: string; played: number; wins: number }[] }).rows;
      return rows.map((r) => ({ ...r, winRate: rate(r.wins, r.played), value: o.sort === 'winrate' ? rate(r.wins, r.played) ?? 0 : r.wins }));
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
        .where(and(eq(awards.guildId, guildId), inArray(awards.code, codes), ...awardFilters(o)))
        .groupBy(players.id)
        .orderBy(sql`${value} desc`, players.competitiveName)
        .limit(limit);
      return rows;
    }
    case 'team_titles': {
      const conds: SQL[] = [eq(tournaments.guildId, guildId), eq(tournaments.status, 'completed'), isNull(teams.deletedAt)];
      if (o.game) conds.push(sql`lower(${tournaments.game}) = lower(${o.game})`);
      if (o.since) conds.push(gte(tournaments.completedAt, o.since));
      if (o.tournamentId) conds.push(eq(tournaments.id, o.tournamentId));
      const value = sql<number>`count(*)::int`;
      return db
        .select({ id: teams.id, name: teams.name, value })
        .from(tournaments)
        .innerJoin(teams, eq(teams.id, tournaments.winnerTeamId))
        .where(and(...conds))
        .groupBy(teams.id)
        .orderBy(sql`${value} desc`, teams.name)
        .limit(limit);
    }
  }
}

/** Position of a team in the server ranking of its game (by wins, then win rate). */
export async function teamRank(db: DbOrTx, guildId: string, teamId: string, game: string): Promise<{ rank: number; of: number } | null> {
  const rows = await leaderboard(db, guildId, 'teams', { game, minMatches: 1, limit: 500 });
  const idx = rows.findIndex((r) => r.id === teamId);
  if (idx === -1) return null;
  return { rank: idx + 1, of: rows.length };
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
export async function teamHonours(db: DbOrTx, guildId: string, teamId: string): Promise<Honour[]> {
  const rows = await db
    .select({ id: tournaments.id, name: tournaments.name, game: tournaments.game, winner: tournaments.winnerTeamId, completedAt: tournaments.completedAt })
    .from(tournaments)
    .where(and(eq(tournaments.guildId, guildId), eq(tournaments.status, 'completed'), or(eq(tournaments.winnerTeamId, teamId), eq(tournaments.runnerUpTeamId, teamId))))
    .orderBy(sql`${tournaments.completedAt} desc nulls last`);
  return rows.map((r) => ({ tournamentId: r.id, name: r.name, game: r.game, place: r.winner === teamId ? 1 : 2, completedAt: r.completedAt }));
}
