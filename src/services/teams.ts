import { and, asc, eq, ilike, inArray, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import {
  guilds,
  matches,
  players,
  teamMembers,
  teams,
  tournamentEntries,
  tournaments,
  transfers,
  type MemberRole,
  type Player,
  type Team,
} from '../db/schema.js';
import { ConflictError, isUniqueViolation, NotFoundError, PermissionError, UserError } from '../lib/errors.js';
import { optionalText, parseColor, requireText, resolveGame } from '../lib/validation.js';
import { audit } from './audit.js';
import {
  assertCanAdministerTeam,
  assertCanManageTeam,
  assertLevel,
  isOrganizer,
  Level,
  type Actor,
} from './permissions.js';
import { getActiveMemberships, getPlayerByUser, requirePlayerByUser, rosterMembership } from './players.js';

export const ROSTER_ROLES: readonly MemberRole[] = ['captain', 'player', 'substitute'];
export const STAFF_ROLES: readonly MemberRole[] = ['coach', 'manager', 'staff'];
export const MAX_TEAM_MEMBERS = 30;

export const ROLE_LABELS: Record<MemberRole, string> = {
  captain: 'Capitaine',
  player: 'Titulaire',
  substitute: 'Remplaçant',
  coach: 'Coach',
  manager: 'Manager',
  staff: 'Staff',
};

export interface RosterEntry {
  memberId: number;
  player: Player;
  role: MemberRole;
  joinedAt: Date;
}

// ─── Queries ───────────────────────────────────────────────────────────────

export async function getTeam(db: DbOrTx, guildId: string, teamId: string): Promise<Team | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(teamId)) return undefined;
  const [row] = await db
    .select()
    .from(teams)
    .where(and(eq(teams.guildId, guildId), eq(teams.id, teamId), isNull(teams.deletedAt)));
  return row;
}

/** Resolves a team from an autocomplete value (id) or a typed name. */
export async function findTeam(db: DbOrTx, guildId: string, idOrName: string): Promise<Team> {
  const byId = await getTeam(db, guildId, idOrName);
  if (byId) return byId;
  const [byName] = await db
    .select()
    .from(teams)
    .where(and(eq(teams.guildId, guildId), isNull(teams.deletedAt), sql`lower(${teams.name}) = lower(${idOrName.trim()})`));
  if (!byName) throw new NotFoundError(`Équipe introuvable : « ${idOrName} ».`);
  return byName;
}

export async function searchTeams(db: DbOrTx, guildId: string, query: string, limit = 25): Promise<Team[]> {
  const q = `%${query.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  return db
    .select()
    .from(teams)
    .where(and(eq(teams.guildId, guildId), isNull(teams.deletedAt), ilike(teams.name, q)))
    .orderBy(asc(teams.name))
    .limit(limit);
}

export async function listTeams(db: DbOrTx, guildId: string, game?: string): Promise<Team[]> {
  const conds = [eq(teams.guildId, guildId), isNull(teams.deletedAt)];
  if (game) conds.push(sql`lower(${teams.game}) = lower(${game})`);
  return db.select().from(teams).where(and(...conds)).orderBy(asc(teams.name));
}

const ROLE_ORDER: Record<MemberRole, number> = { captain: 0, player: 1, substitute: 2, coach: 3, manager: 4, staff: 5 };

export async function getRoster(db: DbOrTx, teamId: string): Promise<RosterEntry[]> {
  const rows = await db
    .select({ memberId: teamMembers.id, player: players, role: teamMembers.role, joinedAt: teamMembers.joinedAt })
    .from(teamMembers)
    .innerJoin(players, eq(players.id, teamMembers.playerId))
    .where(and(eq(teamMembers.teamId, teamId), isNull(teamMembers.leftAt)));
  return rows.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.joinedAt.getTime() - b.joinedAt.getTime());
}

/** Roles a Discord user currently holds in a team (empty if none). */
export async function rolesInTeam(db: DbOrTx, guildId: string, teamId: string, userId: string): Promise<MemberRole[]> {
  const rows = await db
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(players, eq(players.id, teamMembers.playerId))
    .where(and(eq(teamMembers.guildId, guildId), eq(teamMembers.teamId, teamId), eq(players.userId, userId), isNull(teamMembers.leftAt)));
  return rows.map((r) => r.role);
}

/** Teams the user can manage (captain or manager). Organizers can manage all. */
export async function manageableTeams(db: DbOrTx, actor: Actor): Promise<Team[]> {
  if (isOrganizer(actor)) return listTeams(db, actor.guildId);
  return db
    .select({ team: teams })
    .from(teamMembers)
    .innerJoin(players, eq(players.id, teamMembers.playerId))
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(
      and(
        eq(teamMembers.guildId, actor.guildId),
        eq(players.userId, actor.userId),
        isNull(teamMembers.leftAt),
        isNull(teams.deletedAt),
        inArray(teamMembers.role, ['captain', 'manager']),
      ),
    )
    .then((rows) => rows.map((r) => r.team));
}

// ─── Mutations ─────────────────────────────────────────────────────────────

export interface TeamInput {
  name: string;
  game: string;
  tag?: string | null;
  description?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  logoMediaId?: string | null;
  bannerMediaId?: string | null;
}

function validateTag(tag: string | null | undefined): string | null {
  const t = optionalText(tag, 'Tag', 5);
  if (t && !/^[\p{L}\p{N}]{2,5}$/u.test(t)) throw new UserError('Tag : 2 à 5 lettres ou chiffres (ex. `CLT`).');
  return t ? t.toUpperCase() : null;
}

async function guildGames(db: DbOrTx, guildId: string): Promise<{ games: string[]; memberTeamCreation: boolean }> {
  const [g] = await db.select({ games: guilds.games, memberTeamCreation: guilds.memberTeamCreation }).from(guilds).where(eq(guilds.id, guildId));
  return g ?? { games: [], memberTeamCreation: true };
}

/**
 * Creates a team. The captain must have a player profile and must not already be in
 * another active roster. Members may only create a team they captain themselves.
 */
export async function createTeam(
  db: DbOrTx,
  actor: Actor,
  input: TeamInput & { captainUserId?: string },
): Promise<Team> {
  const cfg = await guildGames(db, actor.guildId);
  if (!cfg.memberTeamCreation && !isOrganizer(actor)) {
    throw new PermissionError('Sur ce serveur, seuls les organisateurs peuvent créer des équipes.');
  }
  const captainUserId = input.captainUserId ?? actor.userId;
  if (captainUserId !== actor.userId && !isOrganizer(actor)) {
    throw new PermissionError('Seuls les organisateurs peuvent créer une équipe pour quelqu’un d’autre.');
  }
  const name = requireText(input.name, 'Nom de l’équipe', { min: 2, max: 32 });
  const game = resolveGame(input.game, cfg.games);
  const captain = await requirePlayerByUser(db, actor.guildId, captainUserId, captainUserId === actor.userId);
  const current = rosterMembership(await getActiveMemberships(db, actor.guildId, captain.id));
  if (current) {
    throw new ConflictError(`${captain.competitiveName} fait déjà partie de l’effectif de **${current.team.name}**.`);
  }

  try {
    return await db.transaction(async (tx) => {
      const [team] = await tx
        .insert(teams)
        .values({
          guildId: actor.guildId,
          name,
          game,
          tag: validateTag(input.tag),
          description: optionalText(input.description, 'Description', 500),
          primaryColor: input.primaryColor ? parseColor(input.primaryColor, 'Couleur principale') : null,
          secondaryColor: input.secondaryColor ? parseColor(input.secondaryColor, 'Couleur secondaire') : null,
          logoMediaId: input.logoMediaId ?? null,
          bannerMediaId: input.bannerMediaId ?? null,
          createdBy: actor.userId,
        })
        .returning();
      await tx.insert(teamMembers).values({ guildId: actor.guildId, teamId: team!.id, playerId: captain.id, role: 'captain' });
      await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'team.create', targetType: 'team', targetId: team!.id, data: { name, game, captain: captain.userId } });
      return team!;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(`Une équipe nommée « ${name} » existe déjà, ou le capitaine est déjà dans un effectif.`);
    throw e;
  }
}

export async function updateTeam(db: DbOrTx, actor: Actor, teamId: string, input: Partial<TeamInput>): Promise<Team> {
  const team = await requireTeam(db, actor.guildId, teamId);
  assertCanManageTeam(actor, await rolesInTeam(db, actor.guildId, team.id, actor.userId));
  const v: Partial<typeof teams.$inferInsert> = {};
  if (input.name !== undefined) v.name = requireText(input.name, 'Nom de l’équipe', { min: 2, max: 32 });
  if (input.game !== undefined) {
    const cfg = await guildGames(db, actor.guildId);
    v.game = resolveGame(input.game, cfg.games);
  }
  if (input.tag !== undefined) v.tag = validateTag(input.tag);
  if (input.description !== undefined) v.description = optionalText(input.description, 'Description', 500);
  if (input.primaryColor !== undefined) v.primaryColor = input.primaryColor ? parseColor(input.primaryColor, 'Couleur principale') : null;
  if (input.secondaryColor !== undefined) v.secondaryColor = input.secondaryColor ? parseColor(input.secondaryColor, 'Couleur secondaire') : null;
  if (input.logoMediaId !== undefined) v.logoMediaId = input.logoMediaId;
  if (input.bannerMediaId !== undefined) v.bannerMediaId = input.bannerMediaId;
  if (Object.keys(v).length === 0) throw new UserError('Aucune modification fournie.');
  try {
    const [row] = await db.update(teams).set({ ...v, updatedAt: new Date() }).where(eq(teams.id, team.id)).returning();
    await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'team.update', targetType: 'team', targetId: team.id, data: { fields: Object.keys(v) } });
    return row!;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Une autre équipe porte déjà ce nom.');
    throw e;
  }
}

export async function requireTeam(db: DbOrTx, guildId: string, teamId: string): Promise<Team> {
  const t = await getTeam(db, guildId, teamId);
  if (!t) throw new NotFoundError('Équipe introuvable (elle a peut-être été supprimée).');
  return t;
}

/** Soft delete: ends all memberships; refused while the team plays an ongoing tournament. */
export async function deleteTeam(db: DbOrTx, actor: Actor, teamId: string): Promise<{ team: Team; formerUserIds: string[] }> {
  const team = await requireTeam(db, actor.guildId, teamId);
  assertCanAdministerTeam(actor, await rolesInTeam(db, actor.guildId, team.id, actor.userId));
  const [active] = await db
    .select({ name: tournaments.name })
    .from(tournamentEntries)
    .innerJoin(tournaments, eq(tournaments.id, tournamentEntries.tournamentId))
    .where(
      and(
        eq(tournamentEntries.teamId, team.id),
        eq(tournamentEntries.status, 'approved'),
        inArray(tournaments.status, ['registration', 'ongoing']),
      ),
    )
    .limit(1);
  if (active) throw new ConflictError(`Impossible : l’équipe est engagée dans le tournoi **${active.name}**. Retire-la d’abord.`);
  const roster = await getRoster(db, team.id);
  await db.transaction(async (tx) => {
    const now = new Date();
    await tx.update(teamMembers).set({ leftAt: now }).where(and(eq(teamMembers.teamId, team.id), isNull(teamMembers.leftAt)));
    await tx.update(teams).set({ deletedAt: now }).where(eq(teams.id, team.id));
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'team.delete', targetType: 'team', targetId: team.id, data: { name: team.name } });
  });
  return { team, formerUserIds: roster.map((r) => r.player.userId) };
}

/** Adds a member. Captaincy goes through `setCaptain`; roster conflicts suggest a transfer. */
export async function addMember(db: DbOrTx, actor: Actor, teamId: string, userId: string, role: MemberRole): Promise<RosterEntry> {
  if (role === 'captain') throw new UserError('Pour nommer un capitaine, utilise `/team captain`.');
  const team = await requireTeam(db, actor.guildId, teamId);
  const actorRoles = await rolesInTeam(db, actor.guildId, team.id, actor.userId);
  assertCanManageTeam(actor, actorRoles);
  if (role === 'manager' && !isOrganizer(actor) && !actorRoles.includes('manager')) {
    throw new PermissionError('Seuls les managers et les organisateurs peuvent nommer un manager.');
  }
  const player = await requirePlayerByUser(db, actor.guildId, userId);
  const memberships = await getActiveMemberships(db, actor.guildId, player.id);
  if (memberships.some((m) => m.team.id === team.id)) throw new ConflictError(`${player.competitiveName} fait déjà partie de cette équipe. Utilise \`/team role\` pour changer son rôle.`);
  if (ROSTER_ROLES.includes(role)) {
    const current = rosterMembership(memberships);
    if (current) throw new ConflictError(`${player.competitiveName} est déjà dans l’effectif de **${current.team.name}**. Un organisateur peut le transférer avec \`/player transfer\`.`);
  }
  const roster = await getRoster(db, team.id);
  if (roster.length >= MAX_TEAM_MEMBERS) throw new UserError(`Une équipe est limitée à ${MAX_TEAM_MEMBERS} membres.`);
  try {
    const [row] = await db.insert(teamMembers).values({ guildId: actor.guildId, teamId: team.id, playerId: player.id, role }).returning();
    await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'team.member_add', targetType: 'team', targetId: team.id, data: { player: player.userId, role } });
    return { memberId: row!.id, player, role, joinedAt: row!.joinedAt };
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Ce joueur est déjà dans un effectif ou dans cette équipe.');
    throw e;
  }
}

/** Changes the role of an existing member (not to/from captain). */
export async function changeMemberRole(db: DbOrTx, actor: Actor, teamId: string, userId: string, role: MemberRole): Promise<void> {
  if (role === 'captain') throw new UserError('Pour nommer un capitaine, utilise `/team captain`.');
  const team = await requireTeam(db, actor.guildId, teamId);
  const actorRoles = await rolesInTeam(db, actor.guildId, team.id, actor.userId);
  assertCanManageTeam(actor, actorRoles);
  if (role === 'manager' && !isOrganizer(actor) && !actorRoles.includes('manager')) {
    throw new PermissionError('Seuls les managers et les organisateurs peuvent nommer un manager.');
  }
  const player = await requirePlayerByUser(db, actor.guildId, userId);
  const [member] = await db
    .select()
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.playerId, player.id), isNull(teamMembers.leftAt)));
  if (!member) throw new NotFoundError(`${player.competitiveName} ne fait pas partie de cette équipe.`);
  if (member.role === 'captain') throw new UserError('Le capitaine doit d’abord céder son brassard avec `/team captain`.');
  if (member.role === 'manager' && !isOrganizer(actor) && !actorRoles.includes('manager')) {
    throw new PermissionError('Seuls les managers et les organisateurs peuvent modifier un manager.');
  }
  if (ROSTER_ROLES.includes(role) && !ROSTER_ROLES.includes(member.role)) {
    const current = rosterMembership(await getActiveMemberships(db, actor.guildId, player.id));
    if (current) throw new ConflictError(`${player.competitiveName} est déjà dans l’effectif de **${current.team.name}**.`);
  }
  try {
    await db.update(teamMembers).set({ role }).where(eq(teamMembers.id, member.id));
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Ce joueur est déjà dans l’effectif d’une autre équipe.');
    throw e;
  }
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'team.member_role', targetType: 'team', targetId: team.id, data: { player: player.userId, from: member.role, to: role } });
}

/** Removes a member. Any member may leave by themselves, except the captain. */
export async function removeMember(db: DbOrTx, actor: Actor, teamId: string, userId: string): Promise<Player> {
  const team = await requireTeam(db, actor.guildId, teamId);
  const actorRoles = await rolesInTeam(db, actor.guildId, team.id, actor.userId);
  const self = actor.userId === userId;
  if (!self) assertCanManageTeam(actor, actorRoles);
  const player = await requirePlayerByUser(db, actor.guildId, userId, self);
  const [member] = await db
    .select()
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.playerId, player.id), isNull(teamMembers.leftAt)));
  if (!member) throw new NotFoundError(`${player.competitiveName} ne fait pas partie de cette équipe.`);
  if (member.role === 'captain' && !isOrganizer(actor)) {
    throw new UserError('Le capitaine doit d’abord transmettre le brassard avec `/team captain` avant de quitter l’équipe.');
  }
  if (member.role === 'manager' && !self && !isOrganizer(actor) && !actorRoles.includes('manager')) {
    throw new PermissionError('Un capitaine ne peut pas retirer un manager.');
  }
  await db.update(teamMembers).set({ leftAt: new Date() }).where(eq(teamMembers.id, member.id));
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: self ? 'team.member_leave' : 'team.member_remove', targetType: 'team', targetId: team.id, data: { player: player.userId, role: member.role } });
  return player;
}

/** Hands the captaincy to another member. The previous captain stays as a starter. */
export async function setCaptain(db: DbOrTx, actor: Actor, teamId: string, userId: string): Promise<{ previous?: Player; next: Player }> {
  const team = await requireTeam(db, actor.guildId, teamId);
  const actorRoles = await rolesInTeam(db, actor.guildId, team.id, actor.userId);
  if (!isOrganizer(actor) && !actorRoles.includes('manager') && !actorRoles.includes('captain')) {
    throw new PermissionError('Seuls le capitaine actuel, les managers et les organisateurs peuvent changer de capitaine.');
  }
  const next = await requirePlayerByUser(db, actor.guildId, userId);
  const roster = await getRoster(db, team.id);
  const current = roster.find((r) => r.role === 'captain');
  if (current?.player.id === next.id) throw new UserError(`${next.competitiveName} est déjà capitaine.`);
  const target = roster.find((r) => r.player.id === next.id);
  if (!target) {
    const elsewhere = rosterMembership(await getActiveMemberships(db, actor.guildId, next.id));
    if (elsewhere) throw new ConflictError(`${next.competitiveName} est dans l’effectif de **${elsewhere.team.name}**.`);
  } else if (!ROSTER_ROLES.includes(target.role)) {
    const elsewhere = rosterMembership(await getActiveMemberships(db, actor.guildId, next.id));
    if (elsewhere) throw new ConflictError(`${next.competitiveName} est dans l’effectif de **${elsewhere.team.name}**.`);
  }
  await db.transaction(async (tx) => {
    if (current) await tx.update(teamMembers).set({ role: 'player' }).where(eq(teamMembers.id, current.memberId));
    if (target) await tx.update(teamMembers).set({ role: 'captain' }).where(eq(teamMembers.id, target.memberId));
    else await tx.insert(teamMembers).values({ guildId: actor.guildId, teamId: team.id, playerId: next.id, role: 'captain' });
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'team.captain', targetType: 'team', targetId: team.id, data: { from: current?.player.userId ?? null, to: next.userId } });
  });
  return { previous: current?.player, next };
}

/**
 * Transfers a player to another team's roster (ending any current roster membership).
 * Reserved to organizers so that captains cannot poach players unilaterally.
 */
export async function transferPlayer(
  db: DbOrTx,
  actor: Actor,
  userId: string,
  toTeamId: string,
  role: 'player' | 'substitute' = 'player',
): Promise<{ from?: Team; to: Team; player: Player }> {
  assertLevel(actor, Level.ORGANIZER, 'Les transferts sont validés par les organisateurs.');
  const to = await requireTeam(db, actor.guildId, toTeamId);
  const player = await requirePlayerByUser(db, actor.guildId, userId);
  const memberships = await getActiveMemberships(db, actor.guildId, player.id);
  const current = rosterMembership(memberships);
  if (current?.team.id === to.id) throw new UserError(`${player.competitiveName} est déjà dans cette équipe.`);
  if (current?.role === 'captain') throw new UserError(`${player.competitiveName} est capitaine de **${current.team.name}** : nomme d’abord un autre capitaine.`);
  await db.transaction(async (tx) => {
    const now = new Date();
    if (current) {
      await tx
        .update(teamMembers)
        .set({ leftAt: now })
        .where(and(eq(teamMembers.teamId, current.team.id), eq(teamMembers.playerId, player.id), isNull(teamMembers.leftAt)));
    }
    // A staff membership in the destination team becomes a roster membership.
    await tx
      .update(teamMembers)
      .set({ leftAt: now })
      .where(and(eq(teamMembers.teamId, to.id), eq(teamMembers.playerId, player.id), isNull(teamMembers.leftAt)));
    await tx.insert(teamMembers).values({ guildId: actor.guildId, teamId: to.id, playerId: player.id, role });
    await tx.insert(transfers).values({ guildId: actor.guildId, playerId: player.id, fromTeamId: current?.team.id ?? null, toTeamId: to.id, actorId: actor.userId });
    await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'player.transfer', targetType: 'team', targetId: to.id, data: { player: player.userId, from: current?.team.id ?? null } });
    if (current) {
      await audit(tx, { guildId: actor.guildId, actorId: actor.userId, action: 'team.member_transfer_out', targetType: 'team', targetId: current.team.id, data: { player: player.userId, to: to.id } });
    }
  });
  return { from: current?.team, to, player };
}

export async function transferHistory(db: DbOrTx, guildId: string, playerId: string) {
  return db
    .select()
    .from(transfers)
    .where(and(eq(transfers.guildId, guildId), eq(transfers.playerId, playerId)))
    .orderBy(asc(transfers.createdAt));
}

/** User ids that currently captain / play in any team (used to sync Discord roles). */
export async function userRosterStatus(db: DbOrTx, guildId: string, userId: string): Promise<{ inRoster: boolean; isCaptain: boolean }> {
  const p = await getPlayerByUser(db, guildId, userId);
  if (!p) return { inRoster: false, isCaptain: false };
  const ms = await getActiveMemberships(db, guildId, p.id);
  const roster = rosterMembership(ms);
  return { inRoster: !!roster, isCaptain: roster?.role === 'captain' };
}

/** Recent completed matches of a team (newest first). */
export async function recentTeamMatches(db: DbOrTx, guildId: string, teamId: string, limit = 5) {
  return db
    .select()
    .from(matches)
    .where(
      and(
        eq(matches.guildId, guildId),
        eq(matches.status, 'completed'),
        sql`(${matches.team1Id} = ${teamId} or ${matches.team2Id} = ${teamId})`,
        sql`${matches.team1Id} is not null and ${matches.team2Id} is not null`,
      ),
    )
    .orderBy(sql`${matches.completedAt} desc nulls last`)
    .limit(limit);
}
