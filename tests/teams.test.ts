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

let testDb: DbHandle;
beforeAll(async () => {
  testDb = await createTestDb();
  await ensureGuild(testDb.db, GUILD);
});
afterAll(() => testDb.close());

describe('players', () => {
  it('lets a member register and edit only their own profile', async () => {
    const playerActor = actor('300000000000000001');
    const player = await registerPlayer(testDb.db, playerActor, { competitiveName: 'Ace', nationality: 'fr', jerseyNumber: 10 });
    expect(player.nationality).toBe('FR');
    await expect(updatePlayer(testDb.db, actor('300000000000000002'), playerActor.userId, { position: 'IGL' })).rejects.toBeInstanceOf(PermissionError);
    const updated = await updatePlayer(testDb.db, playerActor, playerActor.userId, { position: 'IGL' });
    expect(updated.position).toBe('IGL');
    await expect(updatePlayer(testDb.db, playerActor, playerActor.userId, { nationality: 'XX' })).rejects.toBeInstanceOf(UserError);
  });

  it('reserves the overall rating to organizers', async () => {
    const playerActor = actor('300000000000000001');
    await expect(setPlayerRating(testDb.db, playerActor, playerActor.userId, 99)).rejects.toBeInstanceOf(PermissionError);
    const player = await setPlayerRating(testDb.db, organizer, playerActor.userId, 87);
    expect(player.rating).toBe(87);
  });
});

describe('teams', () => {
  it('creates a team with its creator as captain and blocks duplicate names', async () => {
    const { team, captainId } = await makeTeam(testDb.db, 'Nova', 1);
    const roster = await getRoster(testDb.db, team.id);
    expect(roster.find((member) => member.role === 'captain')?.player.userId).toBe(captainId);
    await registerPlayer(testDb.db, actor('300000000000000050'), { competitiveName: 'Other' });
    await expect(createTeam(testDb.db, actor('300000000000000050'), { name: 'nova', game: 'Valorant' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('prevents a player from being in two rosters', async () => {
    const alpha = await makeTeam(testDb.db, 'Alpha', 1);
    const bravo = await makeTeam(testDb.db, 'Bravo', 0);
    await expect(addMember(testDb.db, actor(bravo.captainId), bravo.team.id, alpha.players[1]!, 'player')).rejects.toBeInstanceOf(ConflictError);
    // Staff roles are allowed in several teams.
    await addMember(testDb.db, actor(bravo.captainId), bravo.team.id, alpha.players[1]!, 'coach');
  });

  it('enforces captain/manager/member permissions', async () => {
    const { team, captainId, players } = await makeTeam(testDb.db, 'Comet', 2);
    const member = actor(players[1]!);
    await expect(updateTeam(testDb.db, member, team.id, { description: 'x' })).rejects.toBeInstanceOf(PermissionError);
    await updateTeam(testDb.db, actor(captainId), team.id, { description: 'Top team', primaryColor: '#ff00aa' });
    // Captain cannot delete, cannot name a manager.
    await expect(deleteTeam(testDb.db, actor(captainId), team.id)).rejects.toBeInstanceOf(PermissionError);
    await expect(changeMemberRole(testDb.db, actor(captainId), team.id, players[1]!, 'manager')).rejects.toBeInstanceOf(PermissionError);
    // Captain cannot leave without handing over.
    await expect(removeMember(testDb.db, actor(captainId), team.id, captainId)).rejects.toBeInstanceOf(UserError);
    // Member can leave by themselves.
    await removeMember(testDb.db, member, team.id, players[1]!);
    expect((await getRoster(testDb.db, team.id)).some((member) => member.player.userId === players[1])).toBe(false);
  });

  it('hands over captaincy', async () => {
    const { team, captainId, players } = await makeTeam(testDb.db, 'Delta', 1);
    await setCaptain(testDb.db, actor(captainId), team.id, players[1]!);
    const roster = await getRoster(testDb.db, team.id);
    expect(roster.find((member) => member.role === 'captain')?.player.userId).toBe(players[1]);
    expect(roster.find((member) => member.player.userId === captainId)?.role).toBe('player');
  });

  it('transfers are organizer-only and move the roster membership', async () => {
    const sourceTeam = await makeTeam(testDb.db, 'Echo', 1);
    const targetTeam = await makeTeam(testDb.db, 'Foxtrot', 0);
    await expect(transferPlayer(testDb.db, actor(targetTeam.captainId), sourceTeam.players[1]!, targetTeam.team.id)).rejects.toBeInstanceOf(PermissionError);
    const result = await transferPlayer(testDb.db, organizer, sourceTeam.players[1]!, targetTeam.team.id);
    expect(result.from?.id).toBe(sourceTeam.team.id);
    expect((await getRoster(testDb.db, targetTeam.team.id)).map((member) => member.player.userId)).toContain(sourceTeam.players[1]);
    expect((await getRoster(testDb.db, sourceTeam.team.id)).map((member) => member.player.userId)).not.toContain(sourceTeam.players[1]);
  });

  it('only organizers can create teams when member creation is disabled', async () => {
    await updateGuildSettings(testDb.db, admin, { memberTeamCreation: false });
    await registerPlayer(testDb.db, actor('300000000000000070'), { competitiveName: 'Solo' });
    await expect(createTeam(testDb.db, actor('300000000000000070'), { name: 'Solo Team', game: 'Valorant' })).rejects.toBeInstanceOf(PermissionError);
    const createdTeam = await createTeam(testDb.db, organizer, { name: 'Solo Team', game: 'Valorant', captainUserId: '300000000000000070' });
    expect(createdTeam.name).toBe('Solo Team');
    await updateGuildSettings(testDb.db, admin, { memberTeamCreation: true });
  });

  it('validates games against the server list', async () => {
    await updateGuildSettings(testDb.db, admin, { games: ['Valorant', 'Rocket League'] });
    await registerPlayer(testDb.db, actor('300000000000000080'), { competitiveName: 'Gamer' });
    await expect(createTeam(testDb.db, actor('300000000000000080'), { name: 'Wrong Game', game: 'Chess' })).rejects.toBeInstanceOf(UserError);
    const createdTeam = await createTeam(testDb.db, actor('300000000000000080'), { name: 'RL Squad', game: 'rocket league' });
    expect(createdTeam.game).toBe('Rocket League');
    await updateGuildSettings(testDb.db, admin, { games: [] });
  });

  it('isolates data between servers', async () => {
    const other = actor('300000000000000001', Level.ORGANIZER, '100000000000000999');
    await ensureGuild(testDb.db, other.guildId);
    // Same Discord user, but no profile in the other guild.
    await expect(setPlayerRating(testDb.db, other, '300000000000000001', 50)).rejects.toThrow(/profil/);
  });

  it('soft-deletes a team and frees its players', async () => {
    const { team, players } = await makeTeam(testDb.db, 'Golf', 1);
    const result = await deleteTeam(testDb.db, organizer, team.id);
    expect(result.formerUserIds).toHaveLength(2);
    const again = await makeTeam(testDb.db, 'Hotel', 0);
    await addMember(testDb.db, actor(again.captainId), again.team.id, players[1]!, 'player');
  });
});
