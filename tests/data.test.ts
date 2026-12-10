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

let h: DbHandle;
beforeAll(async () => {
  h = await createTestDb();
  await ensureGuild(h.db, GUILD);
});
afterAll(() => h.close());

async function cup(name: string, n: number, format: 'single_elimination' | 'group_stage' = 'single_elimination', extra = {}) {
  const t = await createTournament(h.db, organizer, { name, game: 'Valorant', format, maxTeams: n, ...extra });
  const teams = [];
  for (let i = 0; i < n; i++) {
    const tm = await makeTeam(h.db, `${name}-${i}`, 1);
    await registerTeam(h.db, organizer, t.id, tm.team.id);
    teams.push(tm);
  }
  return { t, teams };
}

async function playAll(tournamentId: string, max = 50, pick: 1 | 2 = 1) {
  for (let g = 0; g < max; g++) {
    const ready = (await listMatches(h.db, tournamentId)).find((m) => m.status === 'ready');
    if (!ready) break;
    await setMatchWinner(h.db, organizer, ready.id, pick);
  }
}

describe('CSV', () => {
  it('reads , or ; with quotes, BOM and CRLF, and writes back', () => {
    const rows = parseCsv('﻿name;note\r\n"Doe; John";"say ""hi"""\r\nAnn;\r\n');
    expect(rows).toEqual([{ name: 'Doe; John', note: 'say "hi"' }, { name: 'Ann', note: '' }]);
    expect(parseCsv('a,b\n1,2')).toEqual([{ a: '1', b: '2' }]);
    const out = toCsv(['a', 'b'], [{ a: 'x;y', b: 'multi\nline' }]);
    expect(parseCsv(out)).toEqual([{ a: 'x;y', b: 'multi\nline' }]);
  });
});

describe('tournament files: export, resume, continue', () => {
  it('round-trips a half-played bracket through JSON and finishes it after import', async () => {
    const { t } = await cup('Resume Cup', 4);
    await startTournament(h.db, organizer, t.id);
    const first = (await listMatches(h.db, t.id)).find((m) => m.status === 'ready')!;
    await setMatchWinner(h.db, organizer, first.id, 2);
    const snap = await tournamentSnapshot(h.db, GUILD, t.id);
    expect(snap.matches.filter((m) => m.status === 'completed')).toHaveLength(1);

    const parsed = parseTournamentFile(JSON.stringify(snap), 'resume.json');
    const res = await importTournament(h.db, organizer, parsed);
    expect(res.createdTeams).toEqual([]); // teams matched by name
    expect(res.tournament.status).toBe('ongoing');
    const ms = await listMatches(h.db, res.tournament.id);
    expect(ms.filter((m) => m.status === 'completed')).toHaveLength(1);
    expect(ms.filter((m) => m.status === 'ready')).toHaveLength(1);
    await playAll(res.tournament.id);
    const done = await getTournament(h.db, GUILD, res.tournament.id);
    expect(done?.status).toBe('completed');
    expect(done?.winnerTeamId).toBeTruthy();
  });

  it('round-trips through CSV (Excel format) and creates missing teams', async () => {
    const { t } = await cup('Csv Cup', 4);
    await startTournament(h.db, organizer, t.id);
    await playAll(t.id);
    const csv = snapshotToCsv(await tournamentSnapshot(h.db, GUILD, t.id)).replace(/Csv Cup-0/g, 'Brand New Team');
    const parsed = parseTournamentFile(csv, 'cup.csv');
    expect(parsed.matches).toHaveLength(3);
    const res = await importTournament(h.db, organizer, parsed);
    expect(res.createdTeams).toEqual(['Brand New Team']);
    expect(res.tournament.status).toBe('completed');
    const created = (await listEntries(h.db, res.tournament.id)).find((e) => e.team.name === 'Brand New Team')!;
    const stats = await teamStats(h.db, GUILD, created.teamId);
    expect(stats.played).toBeGreaterThan(0);
  });

  it('rejects broken files with a clear message', () => {
    expect(() => parseTournamentFile('{"format":"other"}', 'x.json')).toThrow(UserError);
    expect(() => parseTournamentFile('tournament;game\nX;Valorant', 'x.csv')).toThrow(/format/);
  });

  it('keeps the files on disk in sync', async () => {
    const { writeTournamentFiles } = await import('../src/bot/tournamentSync.js');
    const dir = mkdtempSync(path.join(tmpdir(), 'cf-files-'));
    try {
      const { t } = await cup('Disk Cup', 2);
      const ctx = { db: h.db, config: { TOURNAMENT_FILES_DIR: dir } } as never;
      const files = (await writeTournamentFiles(ctx, GUILD, t.id))!;
      expect(readFileSync(files.csv, 'utf8')).toContain('Disk Cup');
      await startTournament(h.db, organizer, t.id);
      await playAll(t.id);
      await writeTournamentFiles(ctx, GUILD, t.id);
      const json = JSON.parse(readFileSync(files.json, 'utf8'));
      expect(json.tournament.status).toBe('completed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('finds a tournament by its short id', async () => {
    const t = await createTournament(h.db, organizer, { name: 'Short Id Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 4 });
    expect((await findTournament(h.db, GUILD, t.id.slice(0, 8))).id).toBe(t.id);
  });
});

describe('stats seeding', () => {
  it('spreads the strongest teams across balanced groups', async () => {
    const { t, teams } = await cup('Seed Cup', 4, 'group_stage', { groupCount: 2 });
    // Give two teams a strong history.
    const rows = [
      { date: '2026-11-01', team1: teams[2]!.team.name, team2: teams[0]!.team.name, score1: '1', score2: '0' },
      { date: '2026-11-02', team1: teams[3]!.team.name, team2: teams[1]!.team.name, score1: '1', score2: '0' },
      { date: '2026-11-03', team1: teams[2]!.team.name, team2: teams[1]!.team.name, score1: '1', score2: '0' },
      { date: '2026-11-04', team1: teams[3]!.team.name, team2: teams[0]!.team.name, score1: '1', score2: '0' },
    ];
    const rep = await importMatches(h.db, organizer, rows);
    expect(rep.errors).toEqual([]);
    const res = await startTournament(h.db, organizer, t.id, 'stats');
    const groups = res.tournament.state.groups as string[][];
    const strong = [teams[2]!.team.id, teams[3]!.team.id];
    // The two strongest teams are seeded 1 and 2, so they land in different groups.
    expect(groups.map((g) => g.filter((id) => strong.includes(id)).length)).toEqual([1, 1]);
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
    const rep = await importPlayers(h.db, organizer, readRows(csv, 'p.csv'));
    expect(rep.ok).toBe(2);
    expect(rep.errors).toEqual([{ line: 4, message: expect.stringContaining('discord_id') }]);
    expect(rep.createdTeams).toEqual(['Import Squad']);
    const zyro = await getPlayerByUser(h.db, GUILD, '310000000000000001');
    expect(zyro?.position).toBe('Duelist');
    expect(zyro?.nationality).toBe('FR');
  });

  it('imports match history (JSON) that counts in the ratio, with real dates', async () => {
    const a = await makeTeam(h.db, 'Hist A', 1);
    const b = await makeTeam(h.db, 'Hist B', 1);
    const json = JSON.stringify([
      { date: '10/11/2026', team1: 'Hist A', team2: 'Hist B', score1: 2, score2: 1, best_of: 3, kind: 'scrim' },
      { date: '2026-11-12', team1: 'Hist B', team2: 'Hist A', score1: 0, score2: 1 },
      { date: '2999-01-01', team1: 'Hist B', team2: 'Hist A', score1: 0, score2: 1 },
    ]);
    const rep = await importMatches(h.db, organizer, readRows(json, 'm.json'));
    expect(rep.ok).toBe(2);
    expect(rep.errors[0]!.message).toMatch(/futur/);
    const sa = await teamStats(h.db, GUILD, a.team.id);
    const sb = await teamStats(h.db, GUILD, b.team.id);
    expect([sa.wins, sa.losses, sb.wins, sb.losses]).toEqual([2, 0, 0, 2]);
  });
});

describe('MVP vote', () => {
  it('lets members vote once (changeable, no self vote) and crowns the most voted player', async () => {
    const { t, teams } = await cup('Vote Cup', 2);
    await startTournament(h.db, organizer, t.id);
    await playAll(t.id);
    const poll = await openMvpPoll(h.db, organizer, { tournamentId: t.id, hours: 24 });
    expect(poll.candidates.length).toBeGreaterThanOrEqual(2);
    await expect(openMvpPoll(h.db, organizer, { tournamentId: t.id, hours: 24 })).rejects.toBeInstanceOf(ConflictError);
    const [p1, p2] = poll.candidates as [string, string];
    const roster = await getRoster(h.db, teams[0]!.team.id);
    const self = roster.find((r) => poll.candidates.includes(r.player.id))!;
    await expect(castVote(h.db, GUILD, poll.id, self.player.userId, self.player.id)).rejects.toThrow(/toi-même/);
    await castVote(h.db, GUILD, poll.id, '400000000000000001', p1);
    await castVote(h.db, GUILD, poll.id, '400000000000000002', p2);
    await castVote(h.db, GUILD, poll.id, '400000000000000002', p1); // changes their mind
    await castVote(h.db, GUILD, poll.id, '400000000000000003', p2);
    await castVote(h.db, GUILD, poll.id, '400000000000000004', p1);
    const tally = await tallyPoll(h.db, poll);
    expect(tally.total).toBe(4);
    expect(tally.rows[0]).toMatchObject({ votes: 3 });
    const res = await closeMvpPoll(h.db, organizer, GUILD, poll.id);
    expect(res.winner?.id).toBe(p1);
    expect(res.awarded).toBe(true);
    const awards = await listAwards(h.db, GUILD, { playerId: p1 });
    expect(awards.some((a) => a.code === 'TOURNAMENT_MVP' && a.tournamentId === t.id)).toBe(true);
    await expect(castVote(h.db, GUILD, poll.id, '400000000000000005', p1)).rejects.toThrow(/terminé/);
  });

  it('includes votes in the privacy export and deletes them on request', async () => {
    const voter = '400000000000000002';
    const before = await exportUserData(h.db, voter, GUILD);
    expect(before.mvpVotes.length).toBeGreaterThan(0);
    await deleteUserData(h.db, voter, GUILD);
    const after = await exportUserData(h.db, voter, GUILD);
    expect(after.mvpVotes).toEqual([]);
  });
});
