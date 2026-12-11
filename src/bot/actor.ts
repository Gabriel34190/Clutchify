import { PermissionFlagsBits, type Interaction } from 'discord.js';
import { ensureGuild } from '../services/guilds.js';
import { resolveLevel, type Actor } from '../services/permissions.js';
import { UserError } from '../lib/errors.js';
import type { Guild } from '../db/schema.js';
import type { AppContext } from './context.js';

export interface ActorContext {
  actor: Actor;
  guild: Guild;
}

/** Builds the permission context of the user behind an interaction (guild-only). */
export async function actorFrom(context: AppContext, interaction: Interaction): Promise<ActorContext> {
  if (!interaction.inGuild() || !interaction.guildId) throw new UserError('Clutchify s’utilise sur un serveur Discord, pas en message privé.');
  const guild = await ensureGuild(context.db, interaction.guildId, context.config.DEFAULT_TIMEZONE);
  const permissions = interaction.memberPermissions;
  const member = interaction.member;
  const roleIds = Array.isArray(member?.roles) ? member.roles : member?.roles ? [...member.roles.cache.keys()] : [];
  const level = resolveLevel(
    {
      userId: interaction.user.id,
      guildId: interaction.guildId,
      hasAdminPermission: !!permissions && (permissions.has(PermissionFlagsBits.Administrator) || permissions.has(PermissionFlagsBits.ManageGuild)),
      roleIds,
    },
    { botOwnerIds: context.config.BOT_OWNER_IDS, organizerRoleId: guild.organizerRoleId },
  );
  return { actor: { userId: interaction.user.id, guildId: interaction.guildId, level }, guild };
}
