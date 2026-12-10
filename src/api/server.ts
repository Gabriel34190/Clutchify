import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { isAppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { periodStart, type Period } from '../lib/time.js';
import { RateLimiter } from '../bot/rateLimit.js';
import { listAwards } from '../services/awards.js';
import { getMedia } from '../services/media.js';
import { getActiveMemberships, getPlayerByUser } from '../services/players.js';
import { leaderboard, playerStats, teamStats, type LeaderboardKind } from '../services/stats.js';
import { getRoster, getTeam, listTeams } from '../services/teams.js';
import { computeTournamentStandings, getTournament, listEntries, listMatches, listTournaments } from '../services/tournaments.js';

/**
 * Read-only REST API, the foundation for a future web dashboard. It reuses the exact same
 * services as the bot (no duplicated business logic). All routes under /v1 require
 * `Authorization: Bearer <API_TOKEN>`; data is always scoped by guild id.
 */
export interface ApiDependencies {
  db: Db;
  token: string;
  logger: Logger;
}

type Handler = (params: Record<string, string>, query: URLSearchParams) => Promise<unknown>;

const SNOWFLAKE = '(\\d{5,25})';
const UUID = '([0-9a-fA-F-]{36})';

function json(response: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  response.end(data);
}

function authorized(request: IncomingMessage, token: string): boolean {
  if (!token) return false;
  const header = request.headers.authorization ?? '';
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function createApiServer(dependencies: ApiDependencies): Server {
  const { db } = dependencies;
  const limiter = new RateLimiter(120, 60_000);
  const routes: [RegExp, Handler][] = [
    [new RegExp(`^/v1/guilds/${SNOWFLAKE}/teams$`), async (params, query) => listTeams(db, params.guildId!, query.get('game') ?? undefined)],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/teams/${UUID}$`),
      async (params) => {
        const team = await getTeam(db, params.guildId!, params.id!);
        if (!team) return null;
        const roster = await getRoster(db, team.id);
        return {
          ...team,
          roster: roster.map((member) => ({ role: member.role, joinedAt: member.joinedAt, player: { id: member.player.id, userId: member.player.userId, competitiveName: member.player.competitiveName, position: member.player.position } })),
          stats: await teamStats(db, params.guildId!, team.id),
          awards: await listAwards(db, params.guildId!, { teamId: team.id }),
        };
      },
    ],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/players/${SNOWFLAKE}$`),
      async (params) => {
        const player = await getPlayerByUser(db, params.guildId!, params.id!);
        if (!player) return null;
        const memberships = await getActiveMemberships(db, params.guildId!, player.id);
        return {
          ...player,
          teams: memberships.map((membership) => ({ teamId: membership.team.id, name: membership.team.name, role: membership.role })),
          stats: await playerStats(db, params.guildId!, player.id),
          awards: await listAwards(db, params.guildId!, { playerId: player.id }),
        };
      },
    ],
    [new RegExp(`^/v1/guilds/${SNOWFLAKE}/tournaments$`), async (params) => listTournaments(db, params.guildId!)],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/tournaments/${UUID}$`),
      async (params) => {
        const tournament = await getTournament(db, params.guildId!, params.id!);
        if (!tournament) return null;
        return {
          ...tournament,
          entries: (await listEntries(db, tournament.id)).map(({ team, ...entry }) => ({ ...entry, teamName: team.name })),
          matches: await listMatches(db, tournament.id),
          standings: tournament.status === 'registration' ? [] : await computeTournamentStandings(db, tournament),
        };
      },
    ],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/leaderboard$`),
      async (params, query) => {
        const kind = (query.get('type') ?? 'players') as LeaderboardKind;
        if (!['players', 'teams', 'captains', 'titles', 'team_titles', 'mvp'].includes(kind)) throw Object.assign(new Error('invalid type'), { status: 400 });
        const period = (query.get('period') ?? 'all') as Period;
        return leaderboard(db, params.guildId!, kind, {
          game: query.get('game') ?? undefined,
          tournamentId: query.get('tournament') ?? undefined,
          since: ['all', '7d', '30d', '90d', '365d'].includes(period) ? periodStart(period) : undefined,
          sort: query.get('sort') === 'winrate' ? 'winrate' : 'wins',
          limit: Math.min(Number(query.get('limit') ?? 25) || 25, 100),
        });
      },
    ],
  ];

  return createServer(async (request, response) => {
    const started = Date.now();
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (request.method !== 'GET') return json(response, 405, { error: 'method_not_allowed' });
      if (url.pathname === '/health') {
        await db.execute(sql`select 1`);
        return json(response, 200, { status: 'ok' });
      }
      const ip = request.socket.remoteAddress ?? 'unknown';
      if (limiter.take(ip) > 0) return json(response, 429, { error: 'rate_limited' });
      if (!url.pathname.startsWith('/v1/')) return json(response, 404, { error: 'not_found' });
      if (!authorized(request, dependencies.token)) return json(response, 401, { error: 'unauthorized' });

      const mediaMatch = new RegExp(`^/v1/guilds/${SNOWFLAKE}/media/${UUID}$`).exec(url.pathname);
      if (mediaMatch) {
        const media = await getMedia(db, mediaMatch[1]!, mediaMatch[2]!);
        if (!media) return json(response, 404, { error: 'not_found' });
        response.writeHead(200, { 'content-type': media.mime, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
        return response.end(media.data);
      }
      for (const [pattern, handler] of routes) {
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        const result = await handler({ guildId: match[1]!, id: match[2] ?? '' }, url.searchParams);
        if (result === null) return json(response, 404, { error: 'not_found' });
        return json(response, 200, { data: result });
      }
      return json(response, 404, { error: 'not_found' });
    } catch (error) {
      const status = (error as { status?: number }).status ?? (isAppError(error) ? 400 : 500);
      if (status >= 500) dependencies.logger.error({ err: error, url: request.url }, 'api error');
      return json(response, status, { error: status >= 500 ? 'internal_error' : (error as Error).message });
    } finally {
      dependencies.logger.debug({ method: request.method, url: request.url, ms: Date.now() - started }, 'api request');
    }
  });
}
