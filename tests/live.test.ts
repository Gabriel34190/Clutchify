import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import { ConflictError, PermissionError } from '../src/lib/errors.js';
import { ensureGuild } from '../src/services/guilds.js';
import { teamStats } from '../src/services/stats.js';
import { createTournament, getTournament, listMatches, registerTeam, setMatchWinner, startTournament } from '../src/services/tournaments.js';
import { createTestDb } from './helpers/db.js';
import { actor, GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let h: DbHandle;
beforeAll(async () => {
  h = await createTestDb();
  await ensureGuild(h.db, GUILD);
});
afterAll(() => h.close());

async function liveCup(name: string, n: number) {
  const t = await createTournament(h.db, organizer, { name, game: 'Valorant', format: 'single_elimination', maxTeams: n, bestOf: 3 });
  const teams = [];
  for (let i = 0; i < n; i++) {
    const tm = await makeTeam(h.db, `${name}-${i}`, 1);
    await registerTeam(h.db, organizer, t.id, tm.team.id);
    teams.push(tm.team);
  }
  await startTournament(h.db, organizer, t.id, 'registration');
  return { t, teams };
}

describe('live mode: click the winner', () => {
  it('advances the bracket, crowns the champion and feeds team W/L without inventing scores', async () => {
    const { t, teams } = await liveCup('Live Cup', 4);
    for (let guard = 0; guard < 10; guard++) {
      const ready = (await listMatches(h.db, t.id)).find((m) => m.status === 'ready');
      if (!ready) break;
      await setMatchWinner(h.db, organizer, ready.id, 1);
    }
    const done = await getTournament(h.db, GUILD, t.id);
    expect(done?.status).toBe('completed');
    const ms = await listMatches(h.db, t.id);
    expect(ms.every((m) => m.status === 'completed' && m.score1 === null && m.score2 === null && !m.forfeit)).toBe(true);
    const champion = await teamStats(h.db, GUILD, done!.winnerTeamId!);
    expect(champion.wins).toBe(2);
    expect(champion.losses).toBe(0);
    const totalPlayed = (await Promise.all(teams.map((x) => teamStats(h.db, GUILD, x.id)))).reduce((s, x) => s + x.played, 0);
    expect(totalPlayed).toBe(6); // 3 matches × 2 teams
  });

  it('fixes a misclick while the next match is unplayed, then freezes it', async () => {
    const { t } = await liveCup('Fix Cup', 4);
    const [m1, m2] = (await listMatches(h.db, t.id)).filter((m) => m.status === 'ready');
    await setMatchWinner(h.db, organizer, m1!.id, 1);
    const fixed = await setMatchWinner(h.db, organizer, m1!.id, 2);
    expect(fixed.match.winnerId).toBe(m1!.team2Id);
    const final = (await listMatches(h.db, t.id)).find((m) => m.id === m1!.nextMatchId)!;
    expect([final.team1Id, final.team2Id]).toContain(m1!.team2Id);
    expect([final.team1Id, final.team2Id]).not.toContain(m1!.team1Id);
    const loser = await teamStats(h.db, GUILD, m1!.team1Id!);
    expect(loser.wins).toBe(0);
    expect(loser.losses).toBe(1);

    await setMatchWinner(h.db, organizer, m2!.id, 1);
    const finalReady = (await listMatches(h.db, t.id)).find((m) => m.id === m1!.nextMatchId)!;
    await setMatchWinner(h.db, organizer, finalReady.id, 1);
    await expect(setMatchWinner(h.db, organizer, m1!.id, 1)).rejects.toBeInstanceOf(ConflictError);
  });

  it('is reserved to organizers', async () => {
    const { t } = await liveCup('Perm Cup', 2);
    const [m] = await listMatches(h.db, t.id);
    await expect(setMatchWinner(h.db, actor('300000000000000001'), m!.id, 1)).rejects.toBeInstanceOf(PermissionError);
  });
});

describe('JSON export', () => {
  it('dumps the server data as serializable JSON, images without bytes', async () => {
    const { exportGuildData } = await import('../src/services/exportData.js');
    const dump = await exportGuildData(h.db, GUILD);
    const parsed = JSON.parse(JSON.stringify(dump)) as typeof dump;
    expect(parsed.format).toBe('clutchify-guild-export');
    expect(parsed.teams.length).toBeGreaterThan(0);
    expect(parsed.matches.length).toBeGreaterThan(0);
    expect(parsed.teams.every((t) => t.guildId === GUILD)).toBe(true);
    expect(JSON.stringify(parsed.media)).not.toContain('"data"');
  });
});

describe('tournament card tracking', () => {
  it('stores the card reference without clobbering the bracket state', async () => {
    const { infoMessageOf, setInfoMessage } = await import('../src/services/tournaments.js');
    const t = await createTournament(h.db, organizer, { name: 'Card Cup', game: 'Valorant', format: 'swiss', maxTeams: 4 });
    for (let k = 0; k < 4; k++) await registerTeam(h.db, organizer, t.id, (await makeTeam(h.db, `Card-${k}`, 1)).team.id);
    await setInfoMessage(h.db, t.id, { channelId: '1', messageId: '2' });
    await startTournament(h.db, organizer, t.id);
    const after = await getTournament(h.db, GUILD, t.id);
    expect(infoMessageOf(after!)).toEqual({ channelId: '1', messageId: '2' });
    expect(after!.state.currentRound).toBe(1);
    await setInfoMessage(h.db, t.id, { channelId: '3', messageId: '4' });
    const again = await getTournament(h.db, GUILD, t.id);
    expect(infoMessageOf(again!)).toEqual({ channelId: '3', messageId: '4' });
    expect(again!.state.currentRound).toBe(1);
  });
});
