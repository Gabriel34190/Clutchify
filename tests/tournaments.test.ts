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

let h: DbHandle;
beforeAll(async () => {
  h = await createTestDb();
  await ensureGuild(h.db, GUILD);
});
afterAll(() => h.close());

let counter = 0;
async function setup(format: TournamentFormat, n: number, extra: Partial<Parameters<typeof createTournament>[2]> = {}) {
  const t = await createTournament(h.db, organizer, { name: `Cup ${format} ${++counter}`, game: 'Valorant', format, maxTeams: Math.max(n, 2), ...extra });
  const teams = [];
  for (let i = 0; i < n; i++) {
    const tm = await makeTeam(h.db, `T${counter}-${format.slice(0, 4)}-${i}`, 1);
    await registerTeam(h.db, organizer, t.id, tm.team.id);
    teams.push(tm);
  }
  return { t, teams };
}

/** Plays every ready match (team1 always wins unless `pick` says otherwise) until the tournament ends. */
async function playOut(tournamentId: string, pick: (m: Match) => 1 | 2 = () => 1) {
  for (let guard = 0; guard < 300; guard++) {
    const ms = await listMatches(h.db, tournamentId);
    const ready = ms.find((m) => m.status === 'ready');
    if (!ready) break;
    const w = pick(ready);
    const need = Math.ceil(ready.bestOf / 2);
    await reportResult(h.db, organizer, ready.id, w === 1 ? need : 0, w === 2 ? need : 0);
  }
  return getTournament(h.db, GUILD, tournamentId);
}

describe('registration', () => {
  it('captains register (pending), organizers approve; duplicates are refused', async () => {
    const t = await createTournament(h.db, organizer, { name: 'Reg Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 2, minRosterSize: 2 });
    const a = await makeTeam(h.db, 'RegA', 1);
    const b = await makeTeam(h.db, 'RegB', 1);
    const c = await makeTeam(h.db, 'RegC', 0);
    const e = await registerTeam(h.db, actor(a.captainId), t.id, a.team.id);
    expect(e.status).toBe('pending');
    await expect(registerTeam(h.db, actor(a.captainId), t.id, a.team.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(registerTeam(h.db, actor(a.players[1]!), t.id, a.team.id)).rejects.toBeInstanceOf(PermissionError);
    await expect(registerTeam(h.db, actor(c.captainId), t.id, c.team.id)).rejects.toThrow(/Effectif insuffisant/);
    await expect(reviewEntry(h.db, actor(a.captainId), e.id, true)).rejects.toBeInstanceOf(PermissionError);
    await reviewEntry(h.db, organizer, e.id, true);
    await registerTeam(h.db, actor(b.captainId), t.id, b.team.id);
    // Tournament is full (2 slots: 1 approved + 1 pending).
    const d = await makeTeam(h.db, 'RegD', 1);
    await expect(registerTeam(h.db, actor(d.captainId), t.id, d.team.id)).rejects.toThrow(/complet/);
    await withdrawTeam(h.db, actor(b.captainId), t.id, b.team.id);
    await registerTeam(h.db, actor(d.captainId), t.id, d.team.id);
    expect((await listEntries(h.db, t.id, ['pending'])).map((x) => x.team.name)).toEqual(['RegD']);
  });

  it('refuses a team from another game and starting with fewer than 2 teams', async () => {
    const t = await createTournament(h.db, organizer, { name: 'Solo Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 4 });
    const x = await makeTeam(h.db, 'OtherGame', 0, 'Rocket League');
    await expect(registerTeam(h.db, organizer, t.id, x.team.id)).rejects.toBeInstanceOf(UserError);
    await expect(startTournament(h.db, organizer, t.id)).rejects.toBeInstanceOf(UserError);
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
  ] as [TournamentFormat, number][])('%s with %i teams completes with a champion', async (format, n) => {
    const { t, teams } = await setup(format, n, { groupCount: 2, advancePerGroup: 2 });
    const started = await startTournament(h.db, organizer, t.id);
    expect(started.tournament.status).toBe('ongoing');
    const done = await playOut(t.id);
    expect(done?.status).toBe('completed');
    expect(done?.winnerTeamId).toBeTruthy();
    const ids = teams.map((x) => x.team.id);
    expect(ids).toContain(done!.winnerTeamId);
    // Champion awards for team and its players.
    const teamAwards = await listAwards(h.db, GUILD, { teamId: done!.winnerTeamId! });
    expect(teamAwards.filter((a) => a.code === 'CHAMPION' && !a.playerId)).toHaveLength(1);
    const winner = teams.find((x) => x.team.id === done!.winnerTeamId)!;
    const cap = await getPlayerByUser(h.db, GUILD, winner.captainId);
    const stats = await playerStats(h.db, GUILD, cap!.id, { tournamentId: t.id });
    expect(stats.titles).toBe(1);
    expect(stats.played).toBeGreaterThan(0);
    const ts = await teamStats(h.db, GUILD, done!.winnerTeamId!, { tournamentId: t.id });
    expect(ts.titles).toBe(1);
    expect(ts.wins).toBeGreaterThan(0);
  });

  it('swiss runs the configured number of rounds', async () => {
    const { t } = await setup('swiss', 8, { swissRounds: 3 });
    await startTournament(h.db, organizer, t.id);
    await playOut(t.id, (m) => (m.number % 2 === 0 ? 1 : 2));
    const ms = await listMatches(h.db, t.id);
    expect(Math.max(...ms.map((m) => m.round))).toBe(3);
    expect(ms.filter((m) => m.team2Id)).toHaveLength(12);
  });

  it('double elimination plays the grand final reset when the lower bracket team wins', async () => {
    const { t } = await setup('double_elimination', 4);
    await startTournament(h.db, organizer, t.id);
    const done = await playOut(t.id, (m) => (m.stage === 'grand_final' ? 2 : 1));
    const ms = await listMatches(h.db, t.id);
    const reset = ms.find((m) => m.stage === 'grand_final_reset')!;
    expect(reset.status).toBe('completed');
    expect(done!.winnerTeamId).toBe(reset.winnerId);
  });
});

describe('result workflow', () => {
  it('captain reports, opponent confirms; same team cannot confirm its own report', async () => {
    const { t, teams } = await setup('single_elimination', 2);
    await startTournament(h.db, organizer, t.id);
    const [m] = await listMatches(h.db, t.id);
    const cap1 = teams.find((x) => x.team.id === m!.team1Id)!.captainId;
    const cap2 = teams.find((x) => x.team.id === m!.team2Id)!.captainId;
    const stranger = (await makeTeam(h.db, 'Stranger', 0)).captainId;
    await expect(reportResult(h.db, actor(stranger), m!.id, 1, 0)).rejects.toBeInstanceOf(PermissionError);
    const r = await reportResult(h.db, actor(cap1), m!.id, 1, 0);
    expect(r.status).toBe('reported');
    await expect(confirmResult(h.db, actor(cap1), m!.id)).rejects.toBeInstanceOf(PermissionError);
    const p = await confirmResult(h.db, actor(cap2), m!.id);
    expect(p.match.winnerId).toBe(m!.team1Id);
    expect(p.completed?.winnerId).toBe(m!.team1Id);
    await expect(reportResult(h.db, actor(cap1), m!.id, 1, 0)).rejects.toBeInstanceOf(ConflictError);
  });

  it('matching counter-reports validate automatically, conflicting ones are disputed', async () => {
    const { t, teams } = await setup('round_robin', 3);
    await startTournament(h.db, organizer, t.id);
    const ms = await listMatches(h.db, t.id);
    const cap = (teamId: string | null) => teams.find((x) => x.team.id === teamId)!.captainId;
    const [m1, m2] = ms;
    await reportResult(h.db, actor(cap(m1!.team1Id)), m1!.id, 0, 1);
    const ok = await reportResult(h.db, actor(cap(m1!.team2Id)), m1!.id, 0, 1);
    expect(ok.status).toBe('validated');
    await reportResult(h.db, actor(cap(m2!.team1Id)), m2!.id, 1, 0);
    const bad = await reportResult(h.db, actor(cap(m2!.team2Id)), m2!.id, 0, 1);
    expect(bad.status).toBe('disputed');
    const back = await disputeResult(h.db, actor(cap(m2!.team2Id)), m2!.id);
    expect(back.status).toBe('ready');
  });

  it('validates scores against best-of', async () => {
    const { t } = await setup('single_elimination', 2, { bestOf: 3 });
    await startTournament(h.db, organizer, t.id);
    const [m] = await listMatches(h.db, t.id);
    await expect(reportResult(h.db, organizer, m!.id, 1, 1)).rejects.toThrow(/égalité/);
    await expect(reportResult(h.db, organizer, m!.id, 3, 0)).rejects.toThrow(/Bo3/);
    await expect(reportResult(h.db, organizer, m!.id, 2, 1)).resolves.toMatchObject({ status: 'validated' });
  });

  it('forfeits count for teams but not for individual stats', async () => {
    const { t, teams } = await setup('single_elimination', 2);
    await startTournament(h.db, organizer, t.id);
    const [m] = await listMatches(h.db, t.id);
    const loser = teams.find((x) => x.team.id === m!.team2Id)!;
    await declareForfeit(h.db, actor(loser.captainId), m!.id, loser.team.id);
    const ts = await teamStats(h.db, GUILD, m!.team1Id!, { tournamentId: t.id });
    expect(ts).toMatchObject({ played: 1, wins: 1 });
    const cap = await getPlayerByUser(h.db, GUILD, teams.find((x) => x.team.id === m!.team1Id)!.captainId);
    expect((await playerStats(h.db, GUILD, cap!.id, { tournamentId: t.id })).played).toBe(0);
  });

  it('disqualification forfeits current and future matches', async () => {
    const { t, teams } = await setup('single_elimination', 4);
    await startTournament(h.db, organizer, t.id);
    const ms = await listMatches(h.db, t.id);
    const target = ms.find((m) => m.round === 1)!.team1Id!;
    await disqualifyTeam(h.db, organizer, t.id, target);
    const after = await listMatches(h.db, t.id);
    const theirs = after.find((m) => m.round === 1 && m.team1Id === target)!;
    expect(theirs.status).toBe('completed');
    expect(theirs.forfeit).toBe(true);
    expect(theirs.winnerId).not.toBe(target);
    expect(teams).toHaveLength(4);
  });

  it('corrections are allowed until the next match is played', async () => {
    const { t } = await setup('single_elimination', 4);
    await startTournament(h.db, organizer, t.id);
    const ms = await listMatches(h.db, t.id);
    const [a, b] = ms.filter((m) => m.round === 1);
    await reportResult(h.db, organizer, a!.id, 1, 0);
    const fixed = await correctResult(h.db, organizer, a!.id, 0, 1);
    expect(fixed.match.winnerId).toBe(a!.team2Id);
    const final = (await listMatches(h.db, t.id)).find((m) => m.round === 2)!;
    expect([final.team1Id, final.team2Id]).toContain(a!.team2Id);
    expect([final.team1Id, final.team2Id]).not.toContain(a!.team1Id);
    await reportResult(h.db, organizer, b!.id, 1, 0);
    await reportResult(h.db, organizer, final.id, 1, 0);
    await expect(correctResult(h.db, organizer, a!.id, 1, 0)).rejects.toBeInstanceOf(ConflictError);
  });

  it('MVP must be in the recorded lineup', async () => {
    const { t, teams } = await setup('single_elimination', 2);
    await startTournament(h.db, organizer, t.id);
    const [m] = await listMatches(h.db, t.id);
    await reportResult(h.db, organizer, m!.id, 1, 0);
    const outsider = (await makeTeam(h.db, 'Outsider', 0)).captainId;
    await expect(setMatchMvp(h.db, organizer, m!.id, outsider)).rejects.toBeInstanceOf(UserError);
    const star = teams.find((x) => x.team.id === m!.team1Id)!.players[1]!;
    await setMatchMvp(h.db, organizer, m!.id, star);
    const p = await getPlayerByUser(h.db, GUILD, star);
    expect((await playerStats(h.db, GUILD, p!.id)).mvps).toBe(1);
  });
});

describe('stats & achievements', () => {
  it('awards win streaks from recorded results and builds leaderboards', async () => {
    const a = await makeTeam(h.db, 'Streakers', 1);
    const b = await makeTeam(h.db, 'Victims', 1);
    for (let i = 0; i < 3; i++) {
      await recordStandaloneMatch(h.db, organizer, { team1Id: a.team.id, team2Id: b.team.id, score1: 1, score2: 0, kind: 'scrim' });
    }
    const cap = await getPlayerByUser(h.db, GUILD, a.captainId);
    const codes = (await listAwards(h.db, GUILD, { playerId: cap!.id })).map((x) => x.code);
    expect(codes).toEqual(expect.arrayContaining(['FIRST_WIN', 'WIN_STREAK_3']));
    expect(codes).not.toContain('WIN_STREAK_5');
    const board = await leaderboard(h.db, GUILD, 'teams', { minMatches: 1, limit: 100 });
    const row = board.find((r) => r.id === a.team.id)!;
    expect(row.wins).toBeGreaterThanOrEqual(3);
    const caps = await leaderboard(h.db, GUILD, 'captains', { minMatches: 1, limit: 100 });
    expect(caps.some((r) => r.userId === a.captainId)).toBe(true);
    await expect(recordStandaloneMatch(h.db, actor(a.captainId), { team1Id: a.team.id, team2Id: b.team.id, score1: 1, score2: 0, kind: 'scrim' })).rejects.toBeInstanceOf(PermissionError);
  });
});
