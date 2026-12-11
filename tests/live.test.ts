import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import { ConflictError, PermissionError } from '../src/lib/errors.js';
import { ensureGuild } from '../src/services/guilds.js';
import { teamStats } from '../src/services/stats.js';
import { createTournament, getTournament, listMatches, registerTeam, setMatchWinner, startTournament } from '../src/services/tournaments.js';
import { createTestDb } from './helpers/db.js';
import { actor, GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let testDb: DbHandle;
beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

async function liveCup(name: string, teamCount: number) {
  const tournament = await createTournament(testDb.db, organizer, { name, game: 'Valorant', format: 'single_elimination', maxTeams: teamCount, bestOf: 3 });
  const teams = [];
  for (let index = 0; index < teamCount; index++) {
    const teamFixture = await makeTeam(testDb.db, `${name}-${index}`, 1);
    await registerTeam(testDb.db, organizer, tournament.id, teamFixture.team.id);
    teams.push(teamFixture.team);
  }
  await startTournament(testDb.db, organizer, tournament.id, 'registration');
  return { tournament, teams };
}

describe('live mode: click the winner', () => {
  it('advances the bracket, crowns the champion and feeds team W/L without inventing scores', async () => {
    const { tournament, teams } = await liveCup('Live Cup', 4);
    for (let guard = 0; guard < 10; guard++) {
      const ready = (await listMatches(testDb.db, tournament.id)).find((match) => match.status === 'ready');
      if (!ready) break;
      await setMatchWinner(testDb.db, organizer, ready.id, 1);
    }
    const done = await getTournament(testDb.db, GUILD, tournament.id);
    expect(done?.status).toBe('completed');
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    expect(tournamentMatches.every((match) => match.status === 'completed' && match.score1 === null && match.score2 === null && !match.forfeit)).toBe(true);
    const champion = await teamStats(testDb.db, GUILD, done!.winnerTeamId!);
    expect(champion.wins).toBe(2);
    expect(champion.losses).toBe(0);
    const totalPlayed = (await Promise.all(teams.map((team) => teamStats(testDb.db, GUILD, team.id)))).reduce((sum, stats) => sum + stats.played, 0);
    expect(totalPlayed).toBe(6); // 3 matches × 2 teams
  });

  it('fixes a misclick while the next match is unplayed, then freezes it', async () => {
    const { tournament } = await liveCup('Fix Cup', 4);
    const [firstMatch, secondMatch] = (await listMatches(testDb.db, tournament.id)).filter((match) => match.status === 'ready');
    await setMatchWinner(testDb.db, organizer, firstMatch!.id, 1);
    const fixed = await setMatchWinner(testDb.db, organizer, firstMatch!.id, 2);
    expect(fixed.match.winnerId).toBe(firstMatch!.team2Id);
    const final = (await listMatches(testDb.db, tournament.id)).find((match) => match.id === firstMatch!.nextMatchId)!;
    expect([final.team1Id, final.team2Id]).toContain(firstMatch!.team2Id);
    expect([final.team1Id, final.team2Id]).not.toContain(firstMatch!.team1Id);
    const loser = await teamStats(testDb.db, GUILD, firstMatch!.team1Id!);
    expect(loser.wins).toBe(0);
    expect(loser.losses).toBe(1);

    await setMatchWinner(testDb.db, organizer, secondMatch!.id, 1);
    const finalReady = (await listMatches(testDb.db, tournament.id)).find((match) => match.id === firstMatch!.nextMatchId)!;
    await setMatchWinner(testDb.db, organizer, finalReady.id, 1);
    await expect(setMatchWinner(testDb.db, organizer, firstMatch!.id, 1)).rejects.toBeInstanceOf(ConflictError);
  });

  it('is reserved to organizers', async () => {
    const { tournament } = await liveCup('Perm Cup', 2);
    const [match] = await listMatches(testDb.db, tournament.id);
    await expect(setMatchWinner(testDb.db, actor('300000000000000001'), match!.id, 1)).rejects.toBeInstanceOf(PermissionError);
  });
});

describe('JSON export', () => {
  it('dumps the server data as serializable JSON, images without bytes', async () => {
    const { exportGuildData } = await import('../src/services/exportData.js');
    const dump = await exportGuildData(testDb.db, GUILD);
    const parsed = JSON.parse(JSON.stringify(dump)) as typeof dump;
    expect(parsed.format).toBe('clutchify-guild-export');
    expect(parsed.teams.length).toBeGreaterThan(0);
    expect(parsed.matches.length).toBeGreaterThan(0);
    expect(parsed.teams.every((tournament) => tournament.guildId === GUILD)).toBe(true);
    expect(JSON.stringify(parsed.media)).not.toContain('"data"');
  });
});

describe('tournament card tracking', () => {
  it('stores the card reference without clobbering the bracket state', async () => {
    const { infoMessageOf, setInfoMessage } = await import('../src/services/tournaments.js');
    const tournament = await createTournament(testDb.db, organizer, { name: 'Card Cup', game: 'Valorant', format: 'swiss', maxTeams: 4 });
    for (let index = 0; index < 4; index++) await registerTeam(testDb.db, organizer, tournament.id, (await makeTeam(testDb.db, `Card-${index}`, 1)).team.id);
    await setInfoMessage(testDb.db, tournament.id, { channelId: '1', messageId: '2' });
    await startTournament(testDb.db, organizer, tournament.id);
    const after = await getTournament(testDb.db, GUILD, tournament.id);
    expect(infoMessageOf(after!)).toEqual({ channelId: '1', messageId: '2' });
    expect(after!.state.currentRound).toBe(1);
    await setInfoMessage(testDb.db, tournament.id, { channelId: '3', messageId: '4' });
    const again = await getTournament(testDb.db, GUILD, tournament.id);
    expect(infoMessageOf(again!)).toEqual({ channelId: '3', messageId: '4' });
    expect(again!.state.currentRound).toBe(1);
  });
});

describe('bracket style & honours', () => {
  it('saves the style at creation, updates it, and rejects unknown themes', async () => {
    const { updateBracketStyle } = await import('../src/services/tournaments.js');
    const tournament = await createTournament(testDb.db, organizer, { name: 'Style Cup', game: 'Valorant', format: 'single_elimination', maxTeams: 4, bracketTheme: 'gold', bracketNeon: false, bracketColor: 0xff2d95 });
    expect([tournament.bracketTheme, tournament.bracketNeon, tournament.bracketColor]).toEqual(['gold', false, 0xff2d95]);
    const themed = await updateBracketStyle(testDb.db, organizer, tournament.id, { theme: 'cyan' });
    expect(themed.bracketTheme).toBe('cyan');
    expect(themed.bracketColor).toBeNull(); // a new theme brings its own colour
    const neon = await updateBracketStyle(testDb.db, organizer, tournament.id, { neon: true, color: 0x00ff00 });
    expect([neon.bracketNeon, neon.bracketColor, neon.bracketTheme]).toEqual([true, 0x00ff00, 'cyan']);
    await expect(updateBracketStyle(testDb.db, organizer, tournament.id, { theme: 'nope' })).rejects.toThrow(/Thème inconnu/);
    await expect(updateBracketStyle(testDb.db, actor('300000000000000002'), tournament.id, { neon: false })).rejects.toBeInstanceOf(PermissionError);
  });

  it('lists the tournaments a team won or reached the final of, by name', async () => {
    const { teamHonours } = await import('../src/services/stats.js');
    const { tournament } = await liveCup('Honour Cup', 2);
    const [final] = await listMatches(testDb.db, tournament.id);
    await setMatchWinner(testDb.db, organizer, final!.id, 1);
    const winner = await teamHonours(testDb.db, GUILD, final!.team1Id!);
    const runner = await teamHonours(testDb.db, GUILD, final!.team2Id!);
    expect(winner).toEqual([expect.objectContaining({ name: 'Honour Cup', place: 1 })]);
    expect(runner).toEqual([expect.objectContaining({ name: 'Honour Cup', place: 2 })]);
  });

  it('renders a styled bracket with logos, background and a crowned champion', async () => {
    const { renderBracketImage } = await import('../src/cards/bracketImage.js');
    const { tryLoadImage } = await import('../src/cards/draw.js');
    const { readFileSync } = await import('node:fs');
    const { tournament } = await liveCup('Render Cup', 4);
    for (let attempt = 0; attempt < 5; attempt++) {
      const ready = (await listMatches(testDb.db, tournament.id)).find((match) => match.status === 'ready');
      if (!ready) break;
      await setMatchWinner(testDb.db, organizer, ready.id, 2);
    }
    const done = await getTournament(testDb.db, GUILD, tournament.id);
    const tournamentMatches = await listMatches(testDb.db, tournament.id);
    const logo = (await tryLoadImage(readFileSync('assets/logo.png')))!;
    const names = new Map(tournamentMatches.flatMap((match) => [match.team1Id, match.team2Id]).filter((teamId): teamId is string => !!teamId).map((id) => [id, `Team ${id.slice(0, 4)}`]));
    for (const neon of [true, false]) {
      const png = renderBracketImage(done!.name, tournamentMatches, names, { neon, background: logo, logos: new Map([[done!.winnerTeamId!, logo]]), championId: done!.winnerTeamId, tournamentLogo: logo, accent: '#22d3ee' });
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect(png.length).toBeGreaterThan(10_000);
    }
  });
});

describe('player labels', () => {
  it('shows players by their Discord mention only', async () => {
    const { playerLabel } = await import('../src/bot/views/teamView.js');
    expect(playerLabel({ userId: '1' })).toBe('<@1>');
  });
});
