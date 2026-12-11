import type { Db } from '../../src/db/client.js';
import { ensureGuild } from '../../src/services/guilds.js';
import { Level, type Actor } from '../../src/services/permissions.js';
import { registerPlayer } from '../../src/services/players.js';
import { addMember, createTeam } from '../../src/services/teams.js';

export const GUILD = '100000000000000001';

export const actor = (userId: string, level: Level = Level.MEMBER, guildId = GUILD): Actor => ({ userId, guildId, level });
export const organizer = actor('900000000000000001', Level.ORGANIZER);
export const admin = actor('900000000000000002', Level.GUILD_ADMIN);

let seq = 0;
/** Creates a team with a captain and `extra` starters. Returns the team and its user ids. */
export async function makeTeam(db: Db, name: string, extra = 1, game = 'Valorant') {
  await ensureGuild(db, GUILD);
  const base = 200000000000000000n + BigInt(++seq * 100);
  const captainId = String(base);
  await registerPlayer(db, actor(captainId), { competitiveName: `${name}-cap` });
  const team = await createTeam(db, actor(captainId), { name, game });
  const players: string[] = [captainId];
  for (let index = 1; index <= extra; index++) {
    const userId = String(base + BigInt(index));
    await registerPlayer(db, actor(userId), { competitiveName: `${name}-p${index}` });
    await addMember(db, actor(captainId), team.id, userId, 'player');
    players.push(userId);
  }
  return { team, captainId, players };
}
