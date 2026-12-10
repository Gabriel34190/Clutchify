import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  type Attachment,
  type Guild as DGuild,
  type GuildTextBasedChannel,
  type MessageCreateOptions,
} from 'discord.js';
import type { Guild } from '../db/schema.js';
import { UserError } from '../lib/errors.js';
import { fetchAndNormalizeImage, storeMedia, type MediaKind } from '../services/media.js';
import { userRosterStatus } from '../services/teams.js';
import type { AppContext } from './context.js';

/** Resolves a text channel the bot can post in, or null. */
export async function resolveTextChannel(ctx: AppContext, guildId: string, channelId: string | null | undefined): Promise<GuildTextBasedChannel | null> {
  if (!channelId) return null;
  try {
    const ch = await ctx.client.channels.fetch(channelId);
    if (!ch || !ch.isTextBased() || ch.isDMBased() || ch.guildId !== guildId) return null;
    const me = ch.guild.members.me;
    if (me && !ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return null;
    return ch;
  } catch {
    return null;
  }
}

/** Posts to a configured channel; failures are logged, never thrown (announcements are best effort). */
export async function postTo(ctx: AppContext, guildId: string, channelId: string | null | undefined, msg: MessageCreateOptions): Promise<string | null> {
  const ch = await resolveTextChannel(ctx, guildId, channelId);
  if (!ch) return null;
  try {
    const sent = await ch.send({ allowedMentions: { parse: ['users'] }, ...msg });
    return sent.id;
  } catch (e) {
    ctx.logger.warn({ err: e, guildId, channelId }, 'announcement failed');
    return null;
  }
}

export const announce = (ctx: AppContext, g: Guild, msg: MessageCreateOptions) => postTo(ctx, g.id, g.announceChannelId, msg);
export const logToGuild = (ctx: AppContext, g: Guild, msg: MessageCreateOptions) => postTo(ctx, g.id, g.logChannelId, { allowedMentions: { parse: [] }, ...msg });

/**
 * Keeps the optional "Player" / "Captain" Discord roles in sync with rosters.
 * Requires Manage Roles and a bot role above the configured roles; silently skipped otherwise.
 */
export async function syncMemberRoles(ctx: AppContext, g: Guild, userIds: string[]): Promise<void> {
  if (!g.playerRoleId && !g.captainRoleId) return;
  let guild: DGuild;
  try {
    guild = await ctx.client.guilds.fetch(g.id);
  } catch {
    return;
  }
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) return;
  for (const userId of new Set(userIds)) {
    try {
      const member = await guild.members.fetch(userId);
      const status = await userRosterStatus(ctx.db, g.id, userId);
      for (const [roleId, wanted] of [
        [g.playerRoleId, status.inRoster],
        [g.captainRoleId, status.isCaptain],
      ] as const) {
        if (!roleId) continue;
        const role = guild.roles.cache.get(roleId);
        if (!role || role.managed || role.position >= me.roles.highest.position) continue;
        const has = member.roles.cache.has(roleId);
        if (wanted && !has) await member.roles.add(roleId, 'Clutchify : effectif');
        if (!wanted && has) await member.roles.remove(roleId, 'Clutchify : effectif');
      }
    } catch (e) {
      if (!(e instanceof DiscordAPIError && e.code === 10007)) ctx.logger.warn({ err: e, userId }, 'role sync failed');
    }
  }
}

/** Stores an uploaded attachment as a sanitised PNG and returns its media id. */
export async function saveAttachment(ctx: AppContext, guildId: string, att: Attachment | null, kind: MediaKind, userId: string): Promise<string | undefined> {
  if (!att) return undefined;
  const img = await fetchAndNormalizeImage({ url: att.url, contentType: att.contentType, size: att.size }, kind);
  const m = await storeMedia(ctx.db, guildId, kind, img, userId);
  return m.id;
}

/** First channel where the bot can greet the server after being added. */
export function findWelcomeChannel(guild: DGuild): GuildTextBasedChannel | null {
  const me = guild.members.me;
  const can = (c: GuildTextBasedChannel) => !!me && !!c.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]);
  if (guild.systemChannel && can(guild.systemChannel)) return guild.systemChannel;
  const channels = [...guild.channels.cache.values()]
    .filter((c): c is GuildTextBasedChannel => c.type === ChannelType.GuildText)
    .sort((a, b) => ('position' in a && 'position' in b ? (a.position as number) - (b.position as number) : 0));
  return channels.find(can) ?? null;
}

/** Max size of an imported CSV/JSON file. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/**
 * Downloads an uploaded CSV/JSON attachment as text. Only Discord's CDN is contacted, and
 * the size is capped (the file is parsed, never executed).
 */
export async function readAttachmentText(att: Attachment): Promise<string> {
  if (!/\.(csv|json|txt)$/i.test(att.name)) throw new UserError('Envoie un fichier .csv ou .json.');
  if (att.size > MAX_IMPORT_BYTES) throw new UserError('Fichier trop lourd (2 Mo maximum).');
  const url = new URL(att.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) throw new UserError('Fichier refusé : il doit être envoyé directement sur Discord.');
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new UserError('Impossible de télécharger le fichier, réessaie.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMPORT_BYTES) throw new UserError('Fichier trop lourd (2 Mo maximum).');
  return buf.toString('utf8');
}
