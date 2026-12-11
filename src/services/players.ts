import { and, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import type { DbOrTransaction } from '../db/client.js';
import { players, teamMembers, teams, type Player, type MemberRole, type Team } from '../db/schema.js';
import { NotFoundError, UserError } from '../lib/errors.js';
import { intInRange, optionalText, parseCountry, requireText } from '../lib/validation.js';
import { audit } from './audit.js';
import { assertCanEditPlayer, assertLevel, Level, type Actor } from './permissions.js';

export async function getPlayerByUser(db: DbOrTransaction, guildId: string, userId: string): Promise<Player | undefined> {
  const [row] = await db
    .select()
    .from(players)
    .where(and(eq(players.guildId, guildId), eq(players.userId, userId)));
  return row;
}

export async function getPlayerById(db: DbOrTransaction, guildId: string, id: string): Promise<Player | undefined> {
  const [row] = await db
    .select()
    .from(players)
    .where(and(eq(players.guildId, guildId), eq(players.id, id)));
  return row;
}

export async function requirePlayerByUser(db: DbOrTransaction, guildId: string, userId: string, self = false): Promise<Player> {
  const player = await getPlayerByUser(db, guildId, userId);
  if (!player) {
    throw new NotFoundError(
      self
        ? 'Tu n’as pas encore de profil joueur. Crée-le avec `/player register`.'
        : 'Ce membre n’a pas encore de profil joueur (il peut le créer avec `/player register`).',
    );
  }
  return player;
}

/** Returns the existing profile or creates a minimal one named after the Discord display name. */
export async function getOrCreatePlayer(db: DbOrTransaction, guildId: string, userId: string, displayName: string): Promise<Player> {
  const existing = await getPlayerByUser(db, guildId, userId);
  if (existing) return existing;
  const name = requireText(displayName.slice(0, 32) || 'Joueur', 'Pseudo', { max: 32 });
  const [row] = await db
    .insert(players)
    .values({ guildId, userId, competitiveName: name })
    .onConflictDoNothing()
    .returning();
  return row ?? (await requirePlayerByUser(db, guildId, userId));
}

export interface PlayerProfileInput {
  competitiveName?: string;
  mainGame?: string | null;
  position?: string | null;
  nationality?: string | null;
  jerseyNumber?: number | null;
  bio?: string | null;
  avatarMediaId?: string | null;
}

function validateProfile(input: PlayerProfileInput): Partial<typeof players.$inferInsert> {
  const values: Partial<typeof players.$inferInsert> = {};
  if (input.competitiveName !== undefined) values.competitiveName = requireText(input.competitiveName, 'Pseudo compétitif', { min: 2, max: 32 });
  if (input.mainGame !== undefined) values.mainGame = optionalText(input.mainGame, 'Jeu principal', 40);
  if (input.position !== undefined) values.position = optionalText(input.position, 'Poste', 32);
  if (input.nationality !== undefined) values.nationality = input.nationality ? parseCountry(input.nationality) : null;
  if (input.jerseyNumber !== undefined) values.jerseyNumber = input.jerseyNumber === null ? null : intInRange(input.jerseyNumber, 'Numéro', 0, 99);
  if (input.bio !== undefined) values.bio = optionalText(input.bio, 'Bio', 200);
  if (input.avatarMediaId !== undefined) values.avatarMediaId = input.avatarMediaId;
  return values;
}

/** Creates the actor's own profile (or updates it if it already exists). */
export async function registerPlayer(db: DbOrTransaction, actor: Actor, input: PlayerProfileInput & { competitiveName: string }): Promise<Player> {
  const values = validateProfile(input);
  const [row] = await db
    .insert(players)
    .values({ guildId: actor.guildId, userId: actor.userId, competitiveName: values.competitiveName!, ...values })
    .onConflictDoUpdate({ target: [players.guildId, players.userId], set: { ...values, updatedAt: new Date() } })
    .returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'player.register', targetType: 'player', targetId: row!.id });
  return row!;
}

export async function updatePlayer(db: DbOrTransaction, actor: Actor, targetUserId: string, input: PlayerProfileInput): Promise<Player> {
  assertCanEditPlayer(actor, targetUserId);
  const player = await requirePlayerByUser(db, actor.guildId, targetUserId, actor.userId === targetUserId);
  const values = validateProfile(input);
  if (Object.keys(values).length === 0) throw new UserError('Aucune modification fournie.');
  const [row] = await db
    .update(players)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(players.id, player.id))
    .returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'player.update', targetType: 'player', targetId: player.id, data: { fields: Object.keys(values) } });
  return row!;
}

/** The overall rating shown on cards is set by organizers only (players can't inflate it). */
export async function setPlayerRating(db: DbOrTransaction, actor: Actor, targetUserId: string, rating: number | null): Promise<Player> {
  assertLevel(actor, Level.ORGANIZER, 'Seuls les organisateurs peuvent attribuer une note générale.');
  const player = await requirePlayerByUser(db, actor.guildId, targetUserId);
  const value = rating === null ? null : intInRange(rating, 'Note', 0, 99);
  const [row] = await db.update(players).set({ rating: value, updatedAt: new Date() }).where(eq(players.id, player.id)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'player.rating', targetType: 'player', targetId: player.id, data: { rating: value } });
  return row!;
}

export interface Membership {
  team: Team;
  role: MemberRole;
  joinedAt: Date;
}

/** Active memberships of a player (roster + staff roles). */
export async function getActiveMemberships(db: DbOrTransaction, guildId: string, playerId: string): Promise<Membership[]> {
  const rows = await db
    .select({ team: teams, role: teamMembers.role, joinedAt: teamMembers.joinedAt })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.guildId, guildId), eq(teamMembers.playerId, playerId), isNull(teamMembers.leftAt), isNull(teams.deletedAt)));
  return rows;
}

export function rosterMembership(memberships: Membership[]): Membership | undefined {
  return memberships.find((membership) => membership.role === 'captain' || membership.role === 'player' || membership.role === 'substitute');
}

export async function searchPlayers(db: DbOrTransaction, guildId: string, query: string, limit = 25): Promise<Player[]> {
  const pattern = `%${query.replace(/[%_\\]/g, (special) => `\\${special}`)}%`;
  return db
    .select()
    .from(players)
    .where(and(eq(players.guildId, guildId), or(ilike(players.competitiveName, pattern), sql`${players.userId} = ${query}`)))
    .orderBy(players.competitiveName)
    .limit(limit);
}

/** GDPR: everything stored about a user in a guild. */
export async function deletePlayerData(db: DbOrTransaction, guildId: string, userId: string): Promise<boolean> {
  const deleted = await db
    .delete(players)
    .where(and(eq(players.guildId, guildId), eq(players.userId, userId)))
    .returning({ id: players.id });
  return deleted.length > 0;
}
