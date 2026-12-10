import { SlashCommandBuilder, PermissionFlagsBits, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { discordTime } from '../../lib/time.js';
import { listAudit } from '../../services/audit.js';
import { assertLevel, Level } from '../../services/permissions.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import type { SlashCommand } from '../types.js';
import { infoEmbed, truncate } from '../ui/embeds.js';

const data = new SlashCommandBuilder()
  .setName('admin')
  .setDescription('Administration Clutchify')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((s) =>
    s
      .setName('audit')
      .setDescription('Journal des dernières actions')
      .addIntegerOption((o) => o.setName('limit').setDescription('Nombre d’entrées (max 50)').setMinValue(1).setMaxValue(50))
      .addUserOption((o) => o.setName('user').setDescription('Filtrer par auteur')),
  );

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(ctx, i);
  assertLevel(actor, Level.GUILD_ADMIN, 'Le journal est réservé aux administrateurs du serveur.');
  const user = i.options.getUser('user');
  let logs = await listAudit(ctx.db, actor.guildId, { limit: user ? 100 : (i.options.getInteger('limit') ?? 20) });
  if (user) logs = logs.filter((l) => l.actorId === user.id).slice(0, i.options.getInteger('limit') ?? 20);
  const lines = logs.map((l) => `${discordTime(l.createdAt, 'f')} · ${l.actorId ? `<@${l.actorId}>` : '_système_'} · \`${l.action}\`${l.targetType ? ` (${l.targetType})` : ''}`);
  await reply(i, { embeds: [infoEmbed('🗂️ Journal d’administration', truncate(lines.join('\n') || '_Aucune entrée._', 4000))], allowedMentions: { parse: [] } });
}

export const adminCommand: SlashCommand = { data, defer: () => 'ephemeral', execute };
