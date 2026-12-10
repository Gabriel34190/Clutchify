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
export interface ApiDeps {
  db: Db;
  token: string;
  logger: Logger;
}

type Handler = (p: Record<string, string>, q: URLSearchParams) => Promise<unknown>;

const SNOWFLAKE = '(\\d{5,25})';
const UUID = '([0-9a-fA-F-]{36})';

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(data);
}

function authorized(req: IncomingMessage, token: string): boolean {
  if (!token) return false;
  const header = req.headers.authorization ?? '';
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function createApiServer(deps: ApiDeps): Server {
  const { db } = deps;
  const limiter = new RateLimiter(120, 60_000);
  const routes: [RegExp, Handler][] = [
    [new RegExp(`^/v1/guilds/${SNOWFLAKE}/teams$`), async (p, q) => listTeams(db, p.g!, q.get('game') ?? undefined)],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/teams/${UUID}$`),
      async (p) => {
        const team = await getTeam(db, p.g!, p.id!);
        if (!team) return null;
        const roster = await getRoster(db, team.id);
        return {
          ...team,
          roster: roster.map((r) => ({ role: r.role, joinedAt: r.joinedAt, player: { id: r.player.id, userId: r.player.userId, competitiveName: r.player.competitiveName, position: r.player.position } })),
          stats: await teamStats(db, p.g!, team.id),
          awards: await listAwards(db, p.g!, { teamId: team.id }),
        };
      },
    ],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/players/${SNOWFLAKE}$`),
      async (p) => {
        const player = await getPlayerByUser(db, p.g!, p.id!);
        if (!player) return null;
        const memberships = await getActiveMemberships(db, p.g!, player.id);
        return {
          ...player,
          teams: memberships.map((m) => ({ teamId: m.team.id, name: m.team.name, role: m.role })),
          stats: await playerStats(db, p.g!, player.id),
          awards: await listAwards(db, p.g!, { playerId: player.id }),
        };
      },
    ],
    [new RegExp(`^/v1/guilds/${SNOWFLAKE}/tournaments$`), async (p) => listTournaments(db, p.g!)],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/tournaments/${UUID}$`),
      async (p) => {
        const t = await getTournament(db, p.g!, p.id!);
        if (!t) return null;
        return {
          ...t,
          entries: (await listEntries(db, t.id)).map(({ team, ...e }) => ({ ...e, teamName: team.name })),
          matches: await listMatches(db, t.id),
          standings: t.status === 'registration' ? [] : await computeTournamentStandings(db, t),
        };
      },
    ],
    [
      new RegExp(`^/v1/guilds/${SNOWFLAKE}/leaderboard$`),
      async (p, q) => {
        const kind = (q.get('type') ?? 'players') as LeaderboardKind;
        if (!['players', 'teams', 'captains', 'titles', 'team_titles', 'mvp'].includes(kind)) throw Object.assign(new Error('invalid type'), { status: 400 });
        const period = (q.get('period') ?? 'all') as Period;
        return leaderboard(db, p.g!, kind, {
          game: q.get('game') ?? undefined,
          tournamentId: q.get('tournament') ?? undefined,
          since: ['all', '7d', '30d', '90d', '365d'].includes(period) ? periodStart(period) : undefined,
          sort: q.get('sort') === 'winrate' ? 'winrate' : 'wins',
          limit: Math.min(Number(q.get('limit') ?? 25) || 25, 100),
        });
      },
    ],
  ];

  return createServer(async (req, res) => {
    const started = Date.now();
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' });
      if (url.pathname === '/health') {
        await db.execute(sql`select 1`);
        return json(res, 200, { status: 'ok' });
      }
      const ip = req.socket.remoteAddress ?? 'unknown';
      if (limiter.take(ip) > 0) return json(res, 429, { error: 'rate_limited' });
      if (!url.pathname.startsWith('/v1/')) return json(res, 404, { error: 'not_found' });
      if (!authorized(req, deps.token)) return json(res, 401, { error: 'unauthorized' });

      const mediaMatch = new RegExp(`^/v1/guilds/${SNOWFLAKE}/media/${UUID}$`).exec(url.pathname);
      if (mediaMatch) {
        const m = await getMedia(db, mediaMatch[1]!, mediaMatch[2]!);
        if (!m) return json(res, 404, { error: 'not_found' });
        res.writeHead(200, { 'content-type': m.mime, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
        return res.end(m.data);
      }
      for (const [re, handler] of routes) {
        const match = re.exec(url.pathname);
        if (!match) continue;
        const result = await handler({ g: match[1]!, id: match[2] ?? '' }, url.searchParams);
        if (result === null) return json(res, 404, { error: 'not_found' });
        return json(res, 200, { data: result });
      }
      return json(res, 404, { error: 'not_found' });
    } catch (e) {
      const status = (e as { status?: number }).status ?? (isAppError(e) ? 400 : 500);
      if (status >= 500) deps.logger.error({ err: e, url: req.url }, 'api error');
      return json(res, status, { error: status >= 500 ? 'internal_error' : (e as Error).message });
    } finally {
      deps.logger.debug({ method: req.method, url: req.url, ms: Date.now() - started }, 'api request');
    }
  });
}
