import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '../src/db/client.js';
import { ConflictError, PermissionError, UserError } from '../src/lib/errors.js';
import { ensureGuild, updateGuildSettings } from '../src/services/guilds.js';
import { Level } from '../src/services/permissions.js';
import { registerPlayer, setPlayerRating, updatePlayer } from '../src/services/players.js';
import {
  addMember,
  changeMemberRole,
  createTeam,
  deleteTeam,
  getRoster,
  removeMember,
  setCaptain,
  transferPlayer,
  updateTeam,
} from '../src/services/teams.js';
import { createTestDb } from './helpers/db.js';
import { actor, admin, GUILD, makeTeam, organizer } from './helpers/fixtures.js';

let h: DbHandle;
beforeAll(async () => {
  h = await createTestDb();
  await ensureGuild(h.db, GUILD);
});
afterAll(() => h.close());

describe('players', () => {
  it('lets a member register and edit only their own profile', async () => {
    const me = actor('300000000000000001');
    const p = await registerPlayer(h.db, me, { competitiveName: 'Ace', nationality: 'fr', jerseyNumber: 10 });
    expect(p.nationality).toBe('FR');
    await expect(updatePlayer(h.db, actor('300000000000000002'), me.userId, { position: 'IGL' })).rejects.toBeInstanceOf(PermissionError);
    const updated = await updatePlayer(h.db, me, me.userId, { position: 'IGL' });
    expect(updated.position).toBe('IGL');
    await expect(updatePlayer(h.db, me, me.userId, { nationality: 'XX' })).rejects.toBeInstanceOf(UserError);
  });

  it('reserves the overall rating to organizers', async () => {
    const me = actor('300000000000000001');
    await expect(setPlayerRating(h.db, me, me.userId, 99)).rejects.toBeInstanceOf(PermissionError);
    const p = await setPlayerRating(h.db, organizer, me.userId, 87);
    expect(p.rating).toBe(87);
  });
});

describe('teams', () => {
  it('creates a team with its creator as captain and blocks duplicate names', async () => {
    const { team, captainId } = await makeTeam(h.db, 'Nova', 1);
    const roster = await getRoster(h.db, team.id);
    expect(roster.find((r) => r.role === 'captain')?.player.userId).toBe(captainId);
    await registerPlayer(h.db, actor('300000000000000050'), { competitiveName: 'Other' });
    await expect(createTeam(h.db, actor('300000000000000050'), { name: 'nova', game: 'Valorant' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('prevents a player from being in two rosters', async () => {
    const a = await makeTeam(h.db, 'Alpha', 1);
    const b = await makeTeam(h.db, 'Bravo', 0);
    await expect(addMember(h.db, actor(b.captainId), b.team.id, a.players[1]!, 'player')).rejects.toBeInstanceOf(ConflictError);
    // Staff roles are allowed in several teams.
    await addMember(h.db, actor(b.captainId), b.team.id, a.players[1]!, 'coach');
  });

  it('enforces captain/manager/member permissions', async () => {
    const { team, captainId, players } = await makeTeam(h.db, 'Comet', 2);
    const member = actor(players[1]!);
    await expect(updateTeam(h.db, member, team.id, { description: 'x' })).rejects.toBeInstanceOf(PermissionError);
    await updateTeam(h.db, actor(captainId), team.id, { description: 'Top team', primaryColor: '#ff00aa' });
    // Captain cannot delete, cannot name a manager.
    await expect(deleteTeam(h.db, actor(captainId), team.id)).rejects.toBeInstanceOf(PermissionError);
    await expect(changeMemberRole(h.db, actor(captainId), team.id, players[1]!, 'manager')).rejects.toBeInstanceOf(PermissionError);
    // Captain cannot leave without handing over.
    await expect(removeMember(h.db, actor(captainId), team.id, captainId)).rejects.toBeInstanceOf(UserError);
    // Member can leave by themselves.
    await removeMember(h.db, member, team.id, players[1]!);
    expect((await getRoster(h.db, team.id)).some((r) => r.player.userId === players[1])).toBe(false);
  });

  it('hands over captaincy', async () => {
    const { team, captainId, players } = await makeTeam(h.db, 'Delta', 1);
    await setCaptain(h.db, actor(captainId), team.id, players[1]!);
    const roster = await getRoster(h.db, team.id);
    expect(roster.find((r) => r.role === 'captain')?.player.userId).toBe(players[1]);
    expect(roster.find((r) => r.player.userId === captainId)?.role).toBe('player');
  });

  it('transfers are organizer-only and move the roster membership', async () => {
    const a = await makeTeam(h.db, 'Echo', 1);
    const b = await makeTeam(h.db, 'Foxtrot', 0);
    await expect(transferPlayer(h.db, actor(b.captainId), a.players[1]!, b.team.id)).rejects.toBeInstanceOf(PermissionError);
    const res = await transferPlayer(h.db, organizer, a.players[1]!, b.team.id);
    expect(res.from?.id).toBe(a.team.id);
    expect((await getRoster(h.db, b.team.id)).map((r) => r.player.userId)).toContain(a.players[1]);
    expect((await getRoster(h.db, a.team.id)).map((r) => r.player.userId)).not.toContain(a.players[1]);
  });

  it('only organizers can create teams when member creation is disabled', async () => {
    await updateGuildSettings(h.db, admin, { memberTeamCreation: false });
    await registerPlayer(h.db, actor('300000000000000070'), { competitiveName: 'Solo' });
    await expect(createTeam(h.db, actor('300000000000000070'), { name: 'Solo Team', game: 'Valorant' })).rejects.toBeInstanceOf(PermissionError);
    const t = await createTeam(h.db, organizer, { name: 'Solo Team', game: 'Valorant', captainUserId: '300000000000000070' });
    expect(t.name).toBe('Solo Team');
    await updateGuildSettings(h.db, admin, { memberTeamCreation: true });
  });

  it('validates games against the server list', async () => {
    await updateGuildSettings(h.db, admin, { games: ['Valorant', 'Rocket League'] });
    await registerPlayer(h.db, actor('300000000000000080'), { competitiveName: 'Gamer' });
    await expect(createTeam(h.db, actor('300000000000000080'), { name: 'Wrong Game', game: 'Chess' })).rejects.toBeInstanceOf(UserError);
    const t = await createTeam(h.db, actor('300000000000000080'), { name: 'RL Squad', game: 'rocket league' });
    expect(t.game).toBe('Rocket League');
    await updateGuildSettings(h.db, admin, { games: [] });
  });

  it('isolates data between servers', async () => {
    const other = actor('300000000000000001', Level.ORGANIZER, '100000000000000999');
    await ensureGuild(h.db, other.guildId);
    // Same Discord user, but no profile in the other guild.
    await expect(setPlayerRating(h.db, other, '300000000000000001', 50)).rejects.toThrow(/profil/);
  });

  it('soft-deletes a team and frees its players', async () => {
    const { team, players } = await makeTeam(h.db, 'Golf', 1);
    const res = await deleteTeam(h.db, organizer, team.id);
    expect(res.formerUserIds).toHaveLength(2);
    const again = await makeTeam(h.db, 'Hotel', 0);
    await addMember(h.db, actor(again.captainId), again.team.id, players[1]!, 'player');
  });
});
