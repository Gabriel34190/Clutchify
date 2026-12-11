/**
 * File: round-points.test.ts
 * Description: Tournaments whose rounds are played to N points: settings and stored round details.
 * Responsibilities:
 * - Validate the "points per round" setting at creation.
 * - Keep round points through a captain report and the opponent's confirmation.
 * - Drop round points when a score is typed without them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import { ensureGuild } from '../src/services/guilds.js';
import { confirmResult, createTournament, listMatches, registerTeam, reportResult, startTournament } from '../src/services/tournaments.js';
import { createTestDb } from './helpers/db.js';
import { actor, GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

async function pointsCup(name: string, roundPoints: number | null) {
  const tournament = await createTournament(testDb.db, organizer, { name, game: 'Valorant', format: 'single_elimination', maxTeams: 2, bestOf: 3, roundPoints });
  const teamA = await makeTeam(testDb.db, `${name}-a`, 1);
  const teamB = await makeTeam(testDb.db, `${name}-b`, 1);
  for (const team of [teamA, teamB]) await registerTeam(testDb.db, organizer, tournament.id, team.team.id);
  await startTournament(testDb.db, organizer, tournament.id, 'registration');
  const [match] = (await listMatches(testDb.db, tournament.id)).filter((candidate) => candidate.status === 'ready');
  return { tournament, match: match!, teamA, teamB };
}

describe('points per round', () => {
  it('is saved at creation and limited to Bo7', async () => {
    const tournament = await createTournament(testDb.db, organizer, { name: 'Points Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 4, bestOf: 3, roundPoints: 10 });
    expect(tournament.roundPoints).toBe(10);
    await expect(createTournament(testDb.db, organizer, { name: 'Too Long', game: 'Valorant', format: 'single_elimination', maxTeams: 4, bestOf: 9, roundPoints: 10 })).rejects.toThrow();
  });

  it('keeps round points through report and confirmation', async () => {
    const { match, teamA, teamB } = await pointsCup('Report Cup', 10);
    const team1Captain = match.team1Id === teamA.team.id ? teamA.captainId : teamB.captainId;
    const team2Captain = team1Captain === teamA.captainId ? teamB.captainId : teamA.captainId;
    const rounds = [
      { points1: 10, points2: 7, winner: 1 as const },
      { points1: 6, points2: 8, winner: 2 as const }, // given by hand when time ran out
      { points1: 10, points2: 3, winner: 1 as const },
    ];
    const reported = await reportResult(testDb.db, actor(team1Captain), match.id, 2, 1, rounds);
    expect(reported.status).toBe('reported');
    if (reported.status === 'reported') expect(reported.match.reportedRoundScores).toEqual(rounds);
    const progress = await confirmResult(testDb.db, actor(team2Captain), match.id);
    expect(progress.match.roundScores).toEqual(rounds);
    expect(progress.match.score1).toBe(2);
  });

  it('rejects round details that disagree with the score, and stores none for a typed score', async () => {
    const { match } = await pointsCup('Typed Cup', 10);
    await expect(reportResult(testDb.db, organizer, match.id, 2, 0, [{ points1: 10, points2: 2, winner: 1 }])).rejects.toThrow();
    const typed = await reportResult(testDb.db, organizer, match.id, 2, 0);
    expect(typed.status).toBe('validated');
    if (typed.status === 'validated') expect(typed.progress.match.roundScores).toBeNull();
  });
});
