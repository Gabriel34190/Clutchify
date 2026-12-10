import { AttachmentBuilder, SlashCommandBuilder, PermissionFlagsBits, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { discordTime } from '../../lib/time.js';
import { listAudit } from '../../services/audit.js';
import { exportGuildData } from '../../services/exportData.js';
import { importMatches, importPlayers, importTemplate, readRows } from '../../services/dataImport.js';
import { readAttachmentText } from '../discord.js';
import { assertLevel, Level } from '../../services/permissions.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import type { SlashCommand } from '../types.js';
import { infoEmbed, successEmbed, truncate } from '../ui/embeds.js';

const data = new SlashCommandBuilder()
  .setName('admin')
  .setDescription('Administration Clutchify')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('audit')
      .setDescription('Journal des dernières actions')
      .addIntegerOption((option) => option.setName('limit').setDescription('Nombre d’entrées (max 50)').setMinValue(1).setMaxValue(50))
      .addUserOption((option) => option.setName('user').setDescription('Filtrer par auteur')),
  )
  .addSubcommand((subcommand) => subcommand.setName('export').setDescription('Télécharger toutes les données du serveur en JSON'))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('import')
      .setDescription('Importer des joueurs ou un historique de matchs (CSV ou JSON)')
      .addStringOption((option) =>
        option.setName('type').setDescription('Contenu du fichier').setRequired(true).addChoices({ name: 'Joueurs (profils + équipes)', value: 'players' }, { name: 'Historique de matchs', value: 'matches' }),
      )
      .addAttachmentOption((option) => option.setName('file').setDescription('Fichier .csv ou .json').setRequired(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('template')
      .setDescription('Modèle CSV à remplir pour l’import')
      .addStringOption((option) =>
        option.setName('type').setDescription('Modèle').setRequired(true).addChoices({ name: 'Joueurs', value: 'players' }, { name: 'Historique de matchs', value: 'matches' }),
      ),
  );

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  if (subcommandName === 'template') {
    const type = interaction.options.getString('type', true) as 'players' | 'matches';
    await reply(interaction, {
      embeds: [
        infoEmbed(
          '📄 Modèle d’import',
          type === 'players'
            ? 'Une ligne par joueur. `discord_id` et `competitive_name` sont obligatoires ; `team` + `role` (captain, player, substitute, coach, manager, staff) placent le joueur dans une équipe ; `game` sert à créer une équipe absente.'
            : 'Une ligne par match déjà joué. `team1`, `team2`, `score1`, `score2` obligatoires ; `date` (2026-12-10 ou 10/12/2026), `best_of`, `kind` (scrim / friendly) et `game` facultatifs. Les résultats comptent dans le ratio des équipes.',
        ),
      ],
      files: [new AttachmentBuilder(Buffer.from(importTemplate(type), 'utf8'), { name: `modele-${type}.csv` })],
    });
    return;
  }
  if (subcommandName === 'import') {
    assertLevel(actor, Level.ORGANIZER, 'L’import est réservé aux organisateurs.');
    const type = interaction.options.getString('type', true) as 'players' | 'matches';
    const attachment = interaction.options.getAttachment('file', true);
    const rows = readRows(await readAttachmentText(attachment), attachment.name);
    const report = type === 'players' ? await importPlayers(context.db, actor, rows) : await importMatches(context.db, actor, rows);
    const errors = report.errors.slice(0, 15).map((error) => `Ligne ${error.line} : ${error.message}`);
    await reply(interaction, {
      embeds: [
        (report.errors.length ? infoEmbed : successEmbed)(
          `📂 Import ${type === 'players' ? 'des joueurs' : 'de l’historique'}`,
          truncate(
            [
              `✅ **${report.ok}** ligne(s) importée(s)${report.errors.length ? ` · ⚠️ **${report.errors.length}** ignorée(s)` : ''}.`,
              report.createdTeams.length ? `Équipe(s) créée(s) : ${report.createdTeams.join(', ')}` : '',
              errors.length ? `\n${errors.join('\n')}${report.errors.length > errors.length ? `\n… et ${report.errors.length - errors.length} autre(s)` : ''}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            4000,
          ),
        ),
      ],
    });
    return;
  }
  if (subcommandName === 'export') {
    assertLevel(actor, Level.GUILD_ADMIN, 'L’export est réservé aux administrateurs du serveur.');
    const dump = await exportGuildData(context.db, actor.guildId);
    const file = new AttachmentBuilder(Buffer.from(JSON.stringify(dump, null, 2), 'utf8'), { name: `clutchify-${actor.guildId}-${new Date().toISOString().slice(0, 10)}.json` });
    await reply(interaction, {
      embeds: [infoEmbed('📦 Export JSON', `${dump.teams.length} équipe(s) · ${dump.players.length} joueur(s) · ${dump.tournaments.length} tournoi(s) · ${dump.matches.length} match(s).\nCe fichier contient des identifiants Discord : garde-le privé.`)],
      files: [file],
    });
    return;
  }
  assertLevel(actor, Level.GUILD_ADMIN, 'Le journal est réservé aux administrateurs du serveur.');
  const user = interaction.options.getUser('user');
  let logs = await listAudit(context.db, actor.guildId, { limit: user ? 100 : (interaction.options.getInteger('limit') ?? 20) });
  if (user) logs = logs.filter((log) => log.actorId === user.id).slice(0, interaction.options.getInteger('limit') ?? 20);
  const lines = logs.map((log) => `${discordTime(log.createdAt, 'f')} · ${log.actorId ? `<@${log.actorId}>` : '_système_'} · \`${log.action}\`${log.targetType ? ` (${log.targetType})` : ''}`);
  await reply(interaction, { embeds: [infoEmbed('🗂️ Journal d’administration', truncate(lines.join('\n') || '_Aucune entrée._', 4000))], allowedMentions: { parse: [] } });
}

export const adminCommand: SlashCommand = { data, defer: () => 'ephemeral', execute };
