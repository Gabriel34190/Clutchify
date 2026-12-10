import { PermissionError } from '../lib/errors.js';
import type { MemberRole } from '../db/schema.js';

/**
 * Permission model.
 *
 * Server-wide levels (ordered):
 *   BOT_ADMIN > GUILD_ADMIN > ORGANIZER > MEMBER
 * Team-scoped roles (MANAGER, CAPTAIN, PLAYER) come from the team roster and only grant
 * rights over *that* team. A captain can manage their team without any server admin right.
 *
 * Every mutating service receives an `Actor` and calls one of the `assert*` helpers.
 */
export enum Level {
  MEMBER = 0,
  ORGANIZER = 20,
  GUILD_ADMIN = 30,
  BOT_ADMIN = 40,
}

export interface Actor {
  userId: string;
  guildId: string;
  level: Level;
}

export interface ActorSource {
  userId: string;
  guildId: string;
  /** Discord `Administrator` or `Manage Server` permission. */
  hasAdminPermission: boolean;
  roleIds: readonly string[];
}

export function resolveLevel(
  source: ActorSource,
  settings: { botOwnerIds: readonly string[]; organizerRoleId: string | null | undefined },
): Level {
  if (settings.botOwnerIds.includes(source.userId)) return Level.BOT_ADMIN;
  if (source.hasAdminPermission) return Level.GUILD_ADMIN;
  if (settings.organizerRoleId && source.roleIds.includes(settings.organizerRoleId)) return Level.ORGANIZER;
  return Level.MEMBER;
}

export function levelLabel(level: Level): string {
  switch (level) {
    case Level.BOT_ADMIN:
      return 'Administrateur Clutchify';
    case Level.GUILD_ADMIN:
      return 'Administrateur du serveur';
    case Level.ORGANIZER:
      return 'Organisateur';
    default:
      return 'Membre';
  }
}

export function isOrganizer(actor: Actor): boolean {
  return actor.level >= Level.ORGANIZER;
}

export function assertLevel(actor: Actor, min: Level, message?: string): void {
  if (actor.level < min) {
    throw new PermissionError(message ?? `Action réservée au niveau « ${levelLabel(min)} » ou supérieur.`);
  }
}

/** Active roster entries of the actor in a given team. */
export type TeamRoleSet = readonly MemberRole[];

export function canManageTeam(actor: Actor, rolesInTeam: TeamRoleSet): boolean {
  return isOrganizer(actor) || rolesInTeam.includes('captain') || rolesInTeam.includes('manager');
}

export function assertCanManageTeam(actor: Actor, rolesInTeam: TeamRoleSet): void {
  if (!canManageTeam(actor, rolesInTeam)) {
    throw new PermissionError('Seuls le capitaine, les managers de l’équipe et les organisateurs peuvent faire ça.');
  }
}

/** Deleting a team or changing its captain is reserved to managers and organizers. */
export function canAdministerTeam(actor: Actor, rolesInTeam: TeamRoleSet): boolean {
  return isOrganizer(actor) || rolesInTeam.includes('manager');
}

export function assertCanAdministerTeam(actor: Actor, rolesInTeam: TeamRoleSet): void {
  if (!canAdministerTeam(actor, rolesInTeam)) {
    throw new PermissionError('Seuls les managers de l’équipe et les organisateurs peuvent faire ça.');
  }
}

/** A user may edit their own profile; organizers may edit anyone's. */
export function assertCanEditPlayer(actor: Actor, targetUserId: string): void {
  if (actor.userId !== targetUserId && !isOrganizer(actor)) {
    throw new PermissionError('Tu ne peux modifier que ton propre profil.');
  }
}
