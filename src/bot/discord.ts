import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  type Attachment,
  type Guild as DiscordGuild,
  type GuildTextBasedChannel,
  type MessageCreateOptions,
} from 'discord.js';
import type { Guild } from '../db/schema.js';
import { UserError } from '../lib/errors.js';
import { fetchAndNormalizeImage, storeMedia, type MediaKind } from '../services/media.js';
import { userRosterStatus } from '../services/teams.js';
import type { AppContext } from './context.js';

/** Resolves a text channel the bot can post in, or null. */
export async function resolveTextChannel(context: AppContext, guildId: string, channelId: string | null | undefined): Promise<GuildTextBasedChannel | null> {
  if (!channelId) return null;
  try {
    const channel = await context.client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || channel.isDMBased() || channel.guildId !== guildId) return null;
    const botMember = channel.guild.members.me;
    if (botMember && !channel.permissionsFor(botMember)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return null;
    return channel;
  } catch {
    return null;
  }
}

/** Posts to a configured channel; failures are logged, never thrown (announcements are best effort). */
export async function postTo(context: AppContext, guildId: string, channelId: string | null | undefined, message: MessageCreateOptions): Promise<string | null> {
  const channel = await resolveTextChannel(context, guildId, channelId);
  if (!channel) return null;
  try {
    const sent = await channel.send({ allowedMentions: { parse: ['users'] }, ...message });
    return sent.id;
  } catch (error) {
    context.logger.warn({ err: error, guildId, channelId }, 'announcement failed');
    return null;
  }
}

export const announce = (context: AppContext, guildSettings: Guild, message: MessageCreateOptions) => postTo(context, guildSettings.id, guildSettings.announceChannelId, message);
export const logToGuild = (context: AppContext, guildSettings: Guild, message: MessageCreateOptions) => postTo(context, guildSettings.id, guildSettings.logChannelId, { allowedMentions: { parse: [] }, ...message });

/**
 * Keeps the optional "Player" / "Captain" Discord roles in sync with rosters.
 * Requires Manage Roles and a bot role above the configured roles; silently skipped otherwise.
 */
export async function syncMemberRoles(context: AppContext, guildSettings: Guild, userIds: string[]): Promise<void> {
  if (!guildSettings.playerRoleId && !guildSettings.captainRoleId) return;
  let guild: DiscordGuild;
  try {
    guild = await context.client.guilds.fetch(guildSettings.id);
  } catch {
    return;
  }
  const botMember = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) return;
  for (const userId of new Set(userIds)) {
    try {
      const member = await guild.members.fetch(userId);
      const status = await userRosterStatus(context.db, guildSettings.id, userId);
      for (const [roleId, wanted] of [
        [guildSettings.playerRoleId, status.inRoster],
        [guildSettings.captainRoleId, status.isCaptain],
      ] as const) {
        if (!roleId) continue;
        const role = guild.roles.cache.get(roleId);
        if (!role || role.managed || role.position >= botMember.roles.highest.position) continue;
        const has = member.roles.cache.has(roleId);
        if (wanted && !has) await member.roles.add(roleId, 'Clutchify : effectif');
        if (!wanted && has) await member.roles.remove(roleId, 'Clutchify : effectif');
      }
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === 10007)) context.logger.warn({ err: error, userId }, 'role sync failed');
    }
  }
}

/** Stores an uploaded attachment as a sanitised PNG and returns its media id. */
export async function saveAttachment(context: AppContext, guildId: string, attachment: Attachment | null, kind: MediaKind, userId: string): Promise<string | undefined> {
  if (!attachment) return undefined;
  const image = await fetchAndNormalizeImage({ url: attachment.url, contentType: attachment.contentType, size: attachment.size }, kind);
  const media = await storeMedia(context.db, guildId, kind, image, userId);
  return media.id;
}

/** First channel where the bot can greet the server after being added. */
export function findWelcomeChannel(guild: DiscordGuild): GuildTextBasedChannel | null {
  const botMember = guild.members.me;
  const canPost = (candidate: GuildTextBasedChannel) => !!botMember && !!candidate.permissionsFor(botMember)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]);
  if (guild.systemChannel && canPost(guild.systemChannel)) return guild.systemChannel;
  const channels = [...guild.channels.cache.values()]
    .filter((candidate): candidate is GuildTextBasedChannel => candidate.type === ChannelType.GuildText)
    .sort((first, second) => ('position' in first && 'position' in second ? (first.position as number) - (second.position as number) : 0));
  return channels.find(canPost) ?? null;
}

/** Max size of an imported CSV/JSON file. */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/**
 * Downloads an uploaded CSV/JSON attachment as text. Only Discord's CDN is contacted, and
 * the size is capped (the file is parsed, never executed).
 */
export async function readAttachmentText(attachment: Attachment): Promise<string> {
  if (!/\.(csv|json|txt)$/i.test(attachment.name)) throw new UserError('Envoie un fichier .csv ou .json.');
  if (attachment.size > MAX_IMPORT_BYTES) throw new UserError('Fichier trop lourd (2 Mo maximum).');
  const url = new URL(attachment.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) throw new UserError('Fichier refusé : il doit être envoyé directement sur Discord.');
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new UserError('Impossible de télécharger le fichier, réessaie.');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_IMPORT_BYTES) throw new UserError('Fichier trop lourd (2 Mo maximum).');
  return buffer.toString('utf8');
}
