import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import { parseCsv, toCsv } from '../src/lib/csv.js';
import { ConflictError, UserError } from '../src/lib/errors.js';
import { importMatches, importPlayers, readRows } from '../src/services/dataImport.js';
import { ensureGuild } from '../src/services/guilds.js';
import { castVote, closeMvpPoll, openMvpPoll, tallyPoll } from '../src/services/mvpVotes.js';
import { getPlayerByUser } from '../src/services/players.js';
import { exportUserData, deleteUserData } from '../src/services/privacy.js';
import { teamStats } from '../src/services/stats.js';
import { getRoster } from '../src/services/teams.js';
import { importTournament, parseTournamentFile, snapshotToCsv, tournamentSnapshot } from '../src/services/tournamentFiles.js';
import { createTournament, findTournament, getTournament, listEntries, listMatches, registerTeam, setMatchWinner, startTournament } from '../src/services/tournaments.js';
import { listAwards } from '../src/services/awards.js';
import { createTestDb } from './helpers/db.js';
import { GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

async function cup(name: string, teamCount: number, format: 'single_elimination' | 'group_stage' = 'single_elimination', extra = {}) {
  const tournament = await createTournament(testDb.db, organizer, { name, game: 'Valorant', format, maxTeams: teamCount, ...extra });
  const teams = [];
  for (let index = 0; index < teamCount; index++) {
    const teamFixture = await makeTeam(testDb.db, `${name}-${index}`, 1);
    await registerTeam(testDb.db, organizer, tournament.id, teamFixture.team.id);
    teams.push(teamFixture);
  }
  return { tournament, teams };
}

async function playAll(tournamentId: string, max = 50, pick: 1 | 2 = 1) {
  for (let attempt = 0; attempt < max; attempt++) {
    const ready = (await listMatches(testDb.db, tournamentId)).find((match) => match.status === 'ready');
    if (!ready) break;
    await setMatchWinner(testDb.db, organizer, ready.id, pick);
  }
}

describe('CSV', () => {
  it('reads , or ; with quotes, BOM and CRLF, and writes back', () => {
    const rows = parseCsv('﻿name;note\r\n"Doe; John";"say ""hi"""\r\nAnn;\r\n');
    expect(rows).toEqual([{ name: 'Doe; John', note: 'say "hi"' }, { name: 'Ann', note: '' }]);
    expect(parseCsv('a,b\n1,2')).toEqual([{ a: '1', b: '2' }]);
    const csv = toCsv(['a', 'b'], [{ a: 'x;y', b: 'multi\nline' }]);
    expect(parseCsv(csv)).toEqual([{ a: 'x;y', b: 'multi\nline' }]);
  });
});

describe('tournament files: export, resume, continue', () => {
  it('round-trips a half-played bracket through JSON and finishes it after import', async () => {
    const { tournament } = await cup('Resume Cup', 4);
    await startTournament(testDb.db, organizer, tournament.id);
    const first = (await listMatches(testDb.db, tournament.id)).find((match) => match.status === 'ready')!;
    await setMatchWinner(testDb.db, organizer, first.id, 2);
    const snapshot = await tournamentSnapshot(testDb.db, GUILD, tournament.id);
    expect(snapshot.matches.filter((match) => match.status === 'completed')).toHaveLength(1);

    const parsed = parseTournamentFile(JSON.stringify(snapshot), 'resume.json');
    const result = await importTournament(testDb.db, organizer, parsed);
    expect(result.createdTeams).toEqual([]); // teams matched by name
    expect(result.tournament.status).toBe('ongoing');
    const tournamentMatches = await listMatches(testDb.db, result.tournament.id);
    expect(tournamentMatches.filter((match) => match.status === 'completed')).toHaveLength(1);
    expect(tournamentMatches.filter((match) => match.status === 'ready')).toHaveLength(1);
    await playAll(result.tournament.id);
    const done = await getTournament(testDb.db, GUILD, result.tournament.id);
    expect(done?.status).toBe('completed');
    expect(done?.winnerTeamId).toBeTruthy();
  });

  it('round-trips through CSV (Excel format) and creates missing teams', async () => {
    const { tournament } = await cup('Csv Cup', 4);
    await startTournament(testDb.db, organizer, tournament.id);
    await playAll(tournament.id);
    const csv = snapshotToCsv(await tournamentSnapshot(testDb.db, GUILD, tournament.id)).replace(/Csv Cup-0/g, 'Brand New Team');
    const parsed = parseTournamentFile(csv, 'cup.csv');
    expect(parsed.matches).toHaveLength(3);
    const result = await importTournament(testDb.db, organizer, parsed);
    expect(result.createdTeams).toEqual(['Brand New Team']);
    expect(result.tournament.status).toBe('completed');
    const created = (await listEntries(testDb.db, result.tournament.id)).find((entry) => entry.team.name === 'Brand New Team')!;
    const stats = await teamStats(testDb.db, GUILD, created.teamId);
    expect(stats.played).toBeGreaterThan(0);
  });

  it('rejects broken files with a clear message', () => {
    expect(() => parseTournamentFile('{"format":"other"}', 'x.json')).toThrow(UserError);
    expect(() => parseTournamentFile('tournament;game\nX;Valorant', 'x.csv')).toThrow(/format/);
  });

  it('keeps the files on disk in sync', async () => {
    const { writeTournamentFiles } = await import('../src/bot/tournamentSync.js');
    const directory = mkdtempSync(path.join(tmpdir(), 'cf-files-'));
    try {
      const { tournament } = await cup('Disk Cup', 2);
      const context = { db: testDb.db, config: { TOURNAMENT_FILES_DIR: directory } } as never;
      const files = (await writeTournamentFiles(context, GUILD, tournament.id))!;
      expect(readFileSync(files.csv, 'utf8')).toContain('Disk Cup');
      await startTournament(testDb.db, organizer, tournament.id);
      await playAll(tournament.id);
      await writeTournamentFiles(context, GUILD, tournament.id);
      const json = JSON.parse(readFileSync(files.json, 'utf8'));
      expect(json.tournament.status).toBe('completed');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('finds a tournament by its short id', async () => {
    const tournament = await createTournament(testDb.db, organizer, { name: 'Short Id Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 4 });
    expect((await findTournament(testDb.db, GUILD, tournament.id.slice(0, 8))).id).toBe(tournament.id);
  });
});

describe('stats seeding', () => {
  it('spreads the strongest teams across balanced groups', async () => {
    const { tournament, teams } = await cup('Seed Cup', 4, 'group_stage', { groupCount: 2 });
    // Give two teams a strong history.
    const rows = [
      { date: '2026-11-01', team1: teams[2]!.team.name, team2: teams[0]!.team.name, score1: '1', score2: '0' },
      { date: '2026-11-02', team1: teams[3]!.team.name, team2: teams[1]!.team.name, score1: '1', score2: '0' },
      { date: '2026-11-03', team1: teams[2]!.team.name, team2: teams[1]!.team.name, score1: '1', score2: '0' },
      { date: '2026-11-04', team1: teams[3]!.team.name, team2: teams[0]!.team.name, score1: '1', score2: '0' },
    ];
    const report = await importMatches(testDb.db, organizer, rows);
    expect(report.errors).toEqual([]);
    const result = await startTournament(testDb.db, organizer, tournament.id, 'stats');
    const groups = result.tournament.state.groups as string[][];
    const strong = [teams[2]!.team.id, teams[3]!.team.id];
    // The two strongest teams are seeded 1 and 2, so they land in different groups.
    expect(groups.map((group) => group.filter((id) => strong.includes(id)).length)).toEqual([1, 1]);
  });
});

describe('imports', () => {
  it('imports players into teams and reports bad rows without stopping', async () => {
    const csv = [
      'discord_id;competitive_name;team;role;game;position;country',
      '310000000000000001;Zyro;Import Squad;captain;Valorant;Duelist;FR',
      '310000000000000002;Kami;Import Squad;titulaire;Valorant;;',
      'oops;Bad;;;;;',
    ].join('\n');
    const report = await importPlayers(testDb.db, organizer, readRows(csv, 'p.csv'));
    expect(report.ok).toBe(2);
    expect(report.errors).toEqual([{ line: 4, message: expect.stringContaining('discord_id') }]);
    expect(report.createdTeams).toEqual(['Import Squad']);
    const zyro = await getPlayerByUser(testDb.db, GUILD, '310000000000000001');
    expect(zyro?.position).toBe('Duelist');
    expect(zyro?.nationality).toBe('FR');
  });

  it('imports match history (JSON) that counts in the ratio, with real dates', async () => {
    const teamA = await makeTeam(testDb.db, 'Hist A', 1);
    const teamB = await makeTeam(testDb.db, 'Hist B', 1);
    const json = JSON.stringify([
      { date: '10/11/2026', team1: 'Hist A', team2: 'Hist B', score1: 2, score2: 1, best_of: 3, kind: 'scrim' },
      { date: '2026-11-12', team1: 'Hist B', team2: 'Hist A', score1: 0, score2: 1 },
      { date: '2999-01-01', team1: 'Hist B', team2: 'Hist A', score1: 0, score2: 1 },
    ]);
    const report = await importMatches(testDb.db, organizer, readRows(json, 'm.json'));
    expect(report.ok).toBe(2);
    expect(report.errors[0]!.message).toMatch(/futur/);
    const statsA = await teamStats(testDb.db, GUILD, teamA.team.id);
    const statsB = await teamStats(testDb.db, GUILD, teamB.team.id);
    expect([statsA.wins, statsA.losses, statsB.wins, statsB.losses]).toEqual([2, 0, 0, 2]);
  });
});

describe('MVP vote', () => {
  it('lets members vote once (changeable, no self vote) and crowns the most voted player', async () => {
    const { tournament, teams } = await cup('Vote Cup', 2);
    await startTournament(testDb.db, organizer, tournament.id);
    await playAll(tournament.id);
    const poll = await openMvpPoll(testDb.db, organizer, { tournamentId: tournament.id, hours: 24 });
    expect(poll.candidates.length).toBeGreaterThanOrEqual(2);
    await expect(openMvpPoll(testDb.db, organizer, { tournamentId: tournament.id, hours: 24 })).rejects.toBeInstanceOf(ConflictError);
    const [firstCandidate, secondCandidate] = poll.candidates as [string, string];
    const roster = await getRoster(testDb.db, teams[0]!.team.id);
    const self = roster.find((member) => poll.candidates.includes(member.player.id))!;
    await expect(castVote(testDb.db, GUILD, poll.id, self.player.userId, self.player.id)).rejects.toThrow(/toi-même/);
    await castVote(testDb.db, GUILD, poll.id, '400000000000000001', firstCandidate);
    await castVote(testDb.db, GUILD, poll.id, '400000000000000002', secondCandidate);
    await castVote(testDb.db, GUILD, poll.id, '400000000000000002', firstCandidate); // changes their mind
    await castVote(testDb.db, GUILD, poll.id, '400000000000000003', secondCandidate);
    await castVote(testDb.db, GUILD, poll.id, '400000000000000004', firstCandidate);
    const tally = await tallyPoll(testDb.db, poll);
    expect(tally.total).toBe(4);
    expect(tally.rows[0]).toMatchObject({ votes: 3 });
    const result = await closeMvpPoll(testDb.db, organizer, GUILD, poll.id);
    expect(result.winner?.id).toBe(firstCandidate);
    expect(result.awarded).toBe(true);
    const awards = await listAwards(testDb.db, GUILD, { playerId: firstCandidate });
    expect(awards.some((award) => award.code === 'TOURNAMENT_MVP' && award.tournamentId === tournament.id)).toBe(true);
    await expect(castVote(testDb.db, GUILD, poll.id, '400000000000000005', firstCandidate)).rejects.toThrow(/terminé/);
  });

  it('includes votes in the privacy export and deletes them on request', async () => {
    const voter = '400000000000000002';
    const before = await exportUserData(testDb.db, voter, GUILD);
    expect(before.mvpVotes.length).toBeGreaterThan(0);
    await deleteUserData(testDb.db, voter, GUILD);
    const after = await exportUserData(testDb.db, voter, GUILD);
    expect(after.mvpVotes).toEqual([]);
  });
});
