import { and, eq, isNotNull, lt } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { guilds, type Guild } from '../db/schema.js';
import { UserError } from '../lib/errors.js';
import { isValidTimeZone } from '../lib/time.js';
import { CARD_TEMPLATE_IDS } from '../cards/templates.js';
import { audit } from './audit.js';
import { assertLevel, Level, type Actor } from './permissions.js';

export const MAX_GAMES = 15;

/** Returns the guild config, creating it with defaults on first contact. */
export async function ensureGuild(db: DbOrTx, guildId: string, defaultTimezone = 'Europe/Paris'): Promise<Guild> {
  const [row] = await db
    .insert(guilds)
    .values({ id: guildId, timezone: defaultTimezone })
    .onConflictDoUpdate({ target: guilds.id, set: { leftAt: null } , setWhere: isNotNull(guilds.leftAt) })
    .returning();
  if (row) return row;
  const [existing] = await db.select().from(guilds).where(eq(guilds.id, guildId));
  if (!existing) throw new Error(`guild ${guildId} vanished`);
  return existing;
}

export async function getGuild(db: DbOrTx, guildId: string): Promise<Guild | undefined> {
  const [row] = await db.select().from(guilds).where(eq(guilds.id, guildId));
  return row;
}

export interface GuildSettingsPatch {
  timezone?: string;
  games?: string[];
  organizerRoleId?: string | null;
  playerRoleId?: string | null;
  captainRoleId?: string | null;
  announceChannelId?: string | null;
  eventChannelId?: string | null;
  logChannelId?: string | null;
  accentColor?: number | null;
  defaultCardTemplate?: string;
  memberTeamCreation?: boolean;
  setupCompleted?: boolean;
}

export function normalizeGames(games: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of games) {
    const g = raw.trim().replace(/\s+/g, ' ');
    if (!g) continue;
    if (g.length > 40) throw new UserError(`Nom de jeu trop long : « ${g.slice(0, 40)}… » (40 caractères max).`);
    if (!seen.has(g.toLowerCase())) seen.set(g.toLowerCase(), g);
  }
  if (seen.size > MAX_GAMES) throw new UserError(`Maximum ${MAX_GAMES} jeux par serveur.`);
  return [...seen.values()];
}

export async function updateGuildSettings(db: DbOrTx, actor: Actor, patch: GuildSettingsPatch): Promise<Guild> {
  assertLevel(actor, Level.GUILD_ADMIN, 'Seuls les administrateurs du serveur peuvent modifier la configuration.');
  const values: Partial<typeof guilds.$inferInsert> = { updatedAt: new Date() };
  if (patch.timezone !== undefined) {
    if (!isValidTimeZone(patch.timezone)) throw new UserError('Fuseau horaire inconnu (ex. `Europe/Paris`).');
    values.timezone = patch.timezone;
  }
  if (patch.games !== undefined) values.games = normalizeGames(patch.games);
  if (patch.defaultCardTemplate !== undefined) {
    if (!CARD_TEMPLATE_IDS.includes(patch.defaultCardTemplate as never)) throw new UserError('Modèle de carte inconnu.');
    values.defaultCardTemplate = patch.defaultCardTemplate;
  }
  for (const k of [
    'organizerRoleId',
    'playerRoleId',
    'captainRoleId',
    'announceChannelId',
    'eventChannelId',
    'logChannelId',
    'accentColor',
    'memberTeamCreation',
    'setupCompleted',
  ] as const) {
    if (patch[k] !== undefined) (values as Record<string, unknown>)[k] = patch[k];
  }
  await ensureGuild(db, actor.guildId);
  const [row] = await db.update(guilds).set(values).where(eq(guilds.id, actor.guildId)).returning();
  await audit(db, { guildId: actor.guildId, actorId: actor.userId, action: 'config.update', targetType: 'guild', targetId: actor.guildId, data: { ...patch } });
  return row!;
}

/** Bot removed from the server: data is kept for a grace period, then purged. */
export async function markGuildLeft(db: DbOrTx, guildId: string): Promise<void> {
  await db.update(guilds).set({ leftAt: new Date() }).where(eq(guilds.id, guildId));
}

/** Deletes every row of guilds the bot left before `cutoff` (cascades to all guild data). */
/** Returns the ids of the purged guilds (their files on disk are removed by the caller). */
export async function purgeLeftGuilds(db: DbOrTx, cutoff: Date): Promise<string[]> {
  const res = await db
    .delete(guilds)
    .where(and(isNotNull(guilds.leftAt), lt(guilds.leftAt, cutoff)))
    .returning({ id: guilds.id });
  return res.map((r) => r.id);
}

/** Immediately and irreversibly deletes all data of a guild (admin request). */
export async function deleteGuildData(db: DbOrTx, actor: Actor): Promise<void> {
  assertLevel(actor, Level.GUILD_ADMIN);
  await db.delete(guilds).where(eq(guilds.id, actor.guildId));
}

