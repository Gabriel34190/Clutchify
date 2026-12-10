import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import type { Match, TournamentFormat } from '../src/db/schema.js';
import { ConflictError, PermissionError, UserError } from '../src/lib/errors.js';
import { listAwards } from '../src/services/awards.js';
import { ensureGuild } from '../src/services/guilds.js';
import { getPlayerByUser } from '../src/services/players.js';
import { leaderboard, playerStats, teamStats } from '../src/services/stats.js';
import {
  confirmResult,
  correctResult,
  createTournament,
  declareForfeit,
  disputeResult,
  disqualifyTeam,
  getTournament,
  listEntries,
  listMatches,
  recordStandaloneMatch,
  registerTeam,
  reportResult,
  reviewEntry,
  setMatchMvp,
  startTournament,
  withdrawTeam,
} from '../src/services/tournaments.js';
import { createTestDb } from './helpers/db.js';
import { actor, GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

let counter = 0;
async function setup(format: TournamentFormat, teamCount: number, extra: Partial<Parameters<typeof createTournament>[2]> = {}) {
  const tournament = await createTournament(testDb.db, organizer, { name: `Cup ${format} ${++counter}`, game: 'Valorant', format, maxTeams: Math.max(teamCount, 2), ...extra });
  const teams = [];
  for (let index = 0; index < teamCount; index++) {
    const teamFixture = await makeTeam(testDb.db, `T${counter}-${format.slice(0, 4)}-${index}`, 1);
    await registerTeam(testDb.db, organizer, tournament.id, teamFixture.team.id);
    teams.push(teamFixture);
  }
  return { tournament, teams };
}

/** Plays every ready match (team1 always wins unless `pick` says otherwise) until the tournament ends. */
async function playOut(tournamentId: string, pick: (match: Match) => 1 | 2 = () => 1) {
  for (let guard = 0; guard < 300; guard++) {
    const tournamentMatches = await listMatches(testDb.db, tournamentId);
    const ready = tournamentMatches.find((match) => match.status === 'ready');
    if (!ready) break;
    const winningSlot = pick(ready);
    const need = Math.ceil(ready.bestOf / 2);
    await reportResult(testDb.db, organizer, ready.id, winningSlot === 1 ? need : 0, winningSlot === 2 ? need : 0);
  }
  return getTournament(testDb.db, GUILD, tournamentId);
}

describe('registration', () => {
  it('captains register (pending), organizers approve; duplicates are refused', async () => {
    const tournament = await createTournament(testDb.db, organizer, { name: 'Reg Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 2, minRosterSize: 2 });
    const teamA = await makeTeam(testDb.db, 'RegA', 1);
    const teamB = await makeTeam(testDb.db, 'RegB', 1);
    const teamC = await makeTeam(testDb.db, 'RegC', 0);
    const entry = await registerTeam(testDb.db, actor(teamA.captainId), tournament.id, teamA.team.id);
    expect(entry.status).toBe('pending');
    await expect(registerTeam(testDb.db, actor(teamA.captainId), tournament.id, teamA.team.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(registerTeam(testDb.db, actor(teamA.players[1]!), tournament.id, teamA.team.id)).rejects.toBeInstanceOf(PermissionError);
    await expect(registerTeam(testDb.db, actor(teamC.captainId), tournament.id, teamC.team.id)).rejects.toThrow(/Effectif insuffisant/);
    await expect(reviewEntry(testDb.db, actor(teamA.captainId), entry.id, true)).rejects.toBeInstanceOf(PermissionError);
    await reviewEntry(testDb.db, organizer, entry.id, true);
    await registerTeam(testDb.db, actor(teamB.captainId), tournament.id, teamB.team.id);
    // Tournament is full (2 slots: 1 approved + 1 pending).
    const teamD = await makeTeam(testDb.db, 'RegD', 1);
    await expect(registerTeam(testDb.db, actor(teamD.captainId), tournament.id, teamD.team.id)).rejects.toThrow(/complet/);
    await withdrawTeam(testDb.db, actor(teamB.captainId), tournament.id, teamB.team.id);
    await registerTeam(testDb.db, actor(teamD.captainId), tournament.id, teamD.team.id);
    expect((await listEntries(testDb.db, tournament.id, ['pending'])).map((entry) => entry.team.name)).toEqual(['RegD']);
  });

  it('refuses a team from another game and starting with fewer than 2 teams', async () => {
    const tournament = await createTournament(testDb.db, organizer, { name: 'Solo Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 4 });
    const otherGameTeam = await makeTeam(testDb.db, 'OtherGame', 0, 'Rocket League');
    await expect(registerTeam(testDb.db, organizer, tournament.id, otherGameTeam.team.id)).rejects.toBeInstanceOf(UserError);
    await expect(startTournament(testDb.db, organizer, tournament.id)).rejects.toBeInstanceOf(UserError);
  });
});

describe('formats end to end', () => {
  it.each([
    ['single_elimination', 5],
    ['double_elimination', 6],
    ['round_robin', 4],
    ['swiss', 6],
    ['group_stage', 6],
    ['groups_playoffs', 8],
  ] as [TournamentFormat, number][])('%s with %i teams completes with a champion', async (format, teamCount) => {
    const { tournament, teams } = await setup(format, teamCount, { groupCount: 2, advancePerGroup: 2 });
    const started = await startTournament(testDb.db, organizer, tournament.id);
    expect(started.tournament.status).toBe('ongoing');
    const done = await playOut(tournament.id);
    expect(done?.status).toBe('completed');
    expect(done?.winnerTeamId).toBeTruthy();
    const ids = teams.map((teamFixture) => teamFixture.team.id);
    expect(ids).toContain(done!.winnerTeamId);
    // Champion awards for team and its players.
    const teamAwards = await listAwards(testDb.db, GUILD, { teamId: done!.winnerTeamId! });
    expect(teamAwards.filter((award) => award.code === 'CHAMPION' && !award.playerId)).toHaveLength(1);
    const winner = teams.find((teamFixture) => teamFixture.team.id === done!.winnerTeamId)!;
    const captainPlayer = await getPlayerByUser(testDb.db, GUILD, winner.captainId);
    const stats = await playerStats(testDb.db, GUILD, captainPlayer!.id, { tournamentId: tournament.id });
    expect(stats.titles).toBe(1);
    expect(stats.played).toBeGreaterThan(0);
    const teamStatistics = await teamStats(testDb.db, GUILD, done!.winnerTeamId!, { tournamentId: tournament.id });
    expect(teamStatistics.titles).toBe(1);
    expect(teamStatistics.wins).toBeGreaterThan(0);
  });

  it('swiss runs the configured number of rounds', async () => {
    const { tournament } = await setup('swiss', 8, { swissRounds: 3 });
    await startTournament(testDb.db, organizer, tournament.id);
    await playOut(tournament.id, (match) => (match.number % 2 === 0 ? 1 : 2));
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    expect(Math.max(...tournamentMatches.map((match) => match.round))).toBe(3);
    expect(tournamentMatches.filter((match) => match.team2Id)).toHaveLength(12);
  });

  it('double elimination plays the grand final reset when the lower bracket team wins', async () => {
    const { tournament } = await setup('double_elimination', 4);
    await startTournament(testDb.db, organizer, tournament.id);
    const done = await playOut(tournament.id, (match) => (match.stage === 'grand_final' ? 2 : 1));
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    const reset = tournamentMatches.find((match) => match.stage === 'grand_final_reset')!;
    expect(reset.status).toBe('completed');
    expect(done!.winnerTeamId).toBe(reset.winnerId);
  });
});

describe('result workflow', () => {
  it('captain reports, opponent confirms; same team cannot confirm its own report', async () => {
    const { tournament, teams } = await setup('single_elimination', 2);
    await startTournament(testDb.db, organizer, tournament.id);
    const [match] = await listMatches(testDb.db, tournament.id);
    const captain1 = teams.find((teamFixture) => teamFixture.team.id === match!.team1Id)!.captainId;
    const captain2 = teams.find((teamFixture) => teamFixture.team.id === match!.team2Id)!.captainId;
    const stranger = (await makeTeam(testDb.db, 'Stranger', 0)).captainId;
    await expect(reportResult(testDb.db, actor(stranger), match!.id, 1, 0)).rejects.toBeInstanceOf(PermissionError);
    const reported = await reportResult(testDb.db, actor(captain1), match!.id, 1, 0);
    expect(reported.status).toBe('reported');
    await expect(confirmResult(testDb.db, actor(captain1), match!.id)).rejects.toBeInstanceOf(PermissionError);
    const progress = await confirmResult(testDb.db, actor(captain2), match!.id);
    expect(progress.match.winnerId).toBe(match!.team1Id);
    expect(progress.completed?.winnerId).toBe(match!.team1Id);
    await expect(reportResult(testDb.db, actor(captain1), match!.id, 1, 0)).rejects.toBeInstanceOf(ConflictError);
  });

  it('matching counter-reports validate automatically, conflicting ones are disputed', async () => {
    const { tournament, teams } = await setup('round_robin', 3);
    await startTournament(testDb.db, organizer, tournament.id);
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    const captainOf = (teamId: string | null) => teams.find((teamFixture) => teamFixture.team.id === teamId)!.captainId;
    const [firstMatch, secondMatch] = tournamentMatches;
    await reportResult(testDb.db, actor(captainOf(firstMatch!.team1Id)), firstMatch!.id, 0, 1);
    const ok = await reportResult(testDb.db, actor(captainOf(firstMatch!.team2Id)), firstMatch!.id, 0, 1);
    expect(ok.status).toBe('validated');
    await reportResult(testDb.db, actor(captainOf(secondMatch!.team1Id)), secondMatch!.id, 1, 0);
    const bad = await reportResult(testDb.db, actor(captainOf(secondMatch!.team2Id)), secondMatch!.id, 0, 1);
    expect(bad.status).toBe('disputed');
    const back = await disputeResult(testDb.db, actor(captainOf(secondMatch!.team2Id)), secondMatch!.id);
    expect(back.status).toBe('ready');
  });

  it('validates scores against best-of', async () => {
    const { tournament } = await setup('single_elimination', 2, { bestOf: 3 });
    await startTournament(testDb.db, organizer, tournament.id);
    const [match] = await listMatches(testDb.db, tournament.id);
    await expect(reportResult(testDb.db, organizer, match!.id, 1, 1)).rejects.toThrow(/égalité/);
    await expect(reportResult(testDb.db, organizer, match!.id, 3, 0)).rejects.toThrow(/Bo3/);
    await expect(reportResult(testDb.db, organizer, match!.id, 2, 1)).resolves.toMatchObject({ status: 'validated' });
  });

  it('forfeits count for teams but not for individual stats', async () => {
    const { tournament, teams } = await setup('single_elimination', 2);
    await startTournament(testDb.db, organizer, tournament.id);
    const [match] = await listMatches(testDb.db, tournament.id);
    const loser = teams.find((teamFixture) => teamFixture.team.id === match!.team2Id)!;
    await declareForfeit(testDb.db, actor(loser.captainId), match!.id, loser.team.id);
    const teamStatistics = await teamStats(testDb.db, GUILD, match!.team1Id!, { tournamentId: tournament.id });
    expect(teamStatistics).toMatchObject({ played: 1, wins: 1 });
    const captainPlayer = await getPlayerByUser(testDb.db, GUILD, teams.find((teamFixture) => teamFixture.team.id === match!.team1Id)!.captainId);
    expect((await playerStats(testDb.db, GUILD, captainPlayer!.id, { tournamentId: tournament.id })).played).toBe(0);
  });

  it('disqualification forfeits current and future matches', async () => {
    const { tournament, teams } = await setup('single_elimination', 4);
    await startTournament(testDb.db, organizer, tournament.id);
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    const target = tournamentMatches.find((match) => match.round === 1)!.team1Id!;
    await disqualifyTeam(testDb.db, organizer, tournament.id, target);
    const after = await listMatches(testDb.db, tournament.id);
    const theirs = after.find((match) => match.round === 1 && match.team1Id === target)!;
    expect(theirs.status).toBe('completed');
    expect(theirs.forfeit).toBe(true);
    expect(theirs.winnerId).not.toBe(target);
    expect(teams).toHaveLength(4);
  });

  it('corrections are allowed until the next match is played', async () => {
    const { tournament } = await setup('single_elimination', 4);
    await startTournament(testDb.db, organizer, tournament.id);
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    const [firstRoundMatch, otherRoundMatch] = tournamentMatches.filter((match) => match.round === 1);
    await reportResult(testDb.db, organizer, firstRoundMatch!.id, 1, 0);
    const fixed = await correctResult(testDb.db, organizer, firstRoundMatch!.id, 0, 1);
    expect(fixed.match.winnerId).toBe(firstRoundMatch!.team2Id);
    const final = (await listMatches(testDb.db, tournament.id)).find((match) => match.round === 2)!;
    expect([final.team1Id, final.team2Id]).toContain(firstRoundMatch!.team2Id);
    expect([final.team1Id, final.team2Id]).not.toContain(firstRoundMatch!.team1Id);
    await reportResult(testDb.db, organizer, otherRoundMatch!.id, 1, 0);
    await reportResult(testDb.db, organizer, final.id, 1, 0);
    await expect(correctResult(testDb.db, organizer, firstRoundMatch!.id, 1, 0)).rejects.toBeInstanceOf(ConflictError);
  });

  it('MVP must be in the recorded lineup', async () => {
    const { tournament, teams } = await setup('single_elimination', 2);
    await startTournament(testDb.db, organizer, tournament.id);
    const [match] = await listMatches(testDb.db, tournament.id);
    await reportResult(testDb.db, organizer, match!.id, 1, 0);
    const outsider = (await makeTeam(testDb.db, 'Outsider', 0)).captainId;
    await expect(setMatchMvp(testDb.db, organizer, match!.id, outsider)).rejects.toBeInstanceOf(UserError);
    const star = teams.find((teamFixture) => teamFixture.team.id === match!.team1Id)!.players[1]!;
    await setMatchMvp(testDb.db, organizer, match!.id, star);
    const player = await getPlayerByUser(testDb.db, GUILD, star);
    expect((await playerStats(testDb.db, GUILD, player!.id)).mvps).toBe(1);
  });
});

describe('stats & achievements', () => {
  it('awards win streaks from recorded results and builds leaderboards', async () => {
    const streakers = await makeTeam(testDb.db, 'Streakers', 1);
    const victims = await makeTeam(testDb.db, 'Victims', 1);
    for (let round = 0; round < 3; round++) {
      await recordStandaloneMatch(testDb.db, organizer, { team1Id: streakers.team.id, team2Id: victims.team.id, score1: 1, score2: 0, kind: 'scrim' });
    }
    const captainPlayer = await getPlayerByUser(testDb.db, GUILD, streakers.captainId);
    const codes = (await listAwards(testDb.db, GUILD, { playerId: captainPlayer!.id })).map((award) => award.code);
    expect(codes).toEqual(expect.arrayContaining(['FIRST_WIN', 'WIN_STREAK_3']));
    expect(codes).not.toContain('WIN_STREAK_5');
    const board = await leaderboard(testDb.db, GUILD, 'teams', { minMatches: 1, limit: 100 });
    const row = board.find((row) => row.id === streakers.team.id)!;
    expect(row.wins).toBeGreaterThanOrEqual(3);
    const captainBoard = await leaderboard(testDb.db, GUILD, 'captains', { minMatches: 1, limit: 100 });
    expect(captainBoard.some((row) => row.userId === streakers.captainId)).toBe(true);
    await expect(recordStandaloneMatch(testDb.db, actor(streakers.captainId), { team1Id: streakers.team.id, team2Id: victims.team.id, score1: 1, score2: 0, kind: 'scrim' })).rejects.toBeInstanceOf(PermissionError);
  });
});
