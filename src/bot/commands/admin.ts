import { AttachmentBuilder, SlashCommandBuilder, PermissionFlagsBits, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { discordTime } from '../../lib/time.js';
import { listAudit } from '../../services/audit.js';
import { exportGuildData } from '../../services/exportData.js';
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
  )
  .addSubcommand((s) => s.setName('export').setDescription('Télécharger toutes les données du serveur en JSON'));

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(ctx, i);
  if (i.options.getSubcommand() === 'export') {
    assertLevel(actor, Level.GUILD_ADMIN, 'L’export est réservé aux administrateurs du serveur.');
    const dump = await exportGuildData(ctx.db, actor.guildId);
    const file = new AttachmentBuilder(Buffer.from(JSON.stringify(dump, null, 2), 'utf8'), { name: `clutchify-${actor.guildId}-${new Date().toISOString().slice(0, 10)}.json` });
    await reply(i, {
      embeds: [infoEmbed('📦 Export JSON', `${dump.teams.length} équipe(s) · ${dump.players.length} joueur(s) · ${dump.tournaments.length} tournoi(s) · ${dump.matches.length} match(s).\nCe fichier contient des identifiants Discord : garde-le privé.`)],
      files: [file],
    });
    return;
  }
  assertLevel(actor, Level.GUILD_ADMIN, 'Le journal est réservé aux administrateurs du serveur.');
  const user = i.options.getUser('user');
  let logs = await listAudit(ctx.db, actor.guildId, { limit: user ? 100 : (i.options.getInteger('limit') ?? 20) });
  if (user) logs = logs.filter((l) => l.actorId === user.id).slice(0, i.options.getInteger('limit') ?? 20);
  const lines = logs.map((l) => `${discordTime(l.createdAt, 'f')} · ${l.actorId ? `<@${l.actorId}>` : '_système_'} · \`${l.action}\`${l.targetType ? ` (${l.targetType})` : ''}`);
  await reply(i, { embeds: [infoEmbed('🗂️ Journal d’administration', truncate(lines.join('\n') || '_Aucune entrée._', 4000))], allowedMentions: { parse: [] } });
}

export const adminCommand: SlashCommand = { data, defer: () => 'ephemeral', execute };
