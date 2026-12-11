import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  InteractionContextType,
} from 'discord.js';
import { CARD_TEMPLATE_IDS, CARD_TEMPLATES } from '../../cards/templates.js';
import type { Guild } from '../../db/schema.js';
import { deleteGuildData, updateGuildSettings, type GuildSettingsPatch } from '../../services/guilds.js';
import { assertLevel, Level } from '../../services/permissions.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { deleteTournamentFiles } from '../tournamentSync.js';
import { reply } from '../respond.js';
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, field, infoEmbed, successEmbed, warningEmbed } from '../ui/embeds.js';

const data = new SlashCommandBuilder()
  .setName('config')
  .setDescription('Configuration de Clutchify (administrateurs)')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) => subcommand.setName('show').setDescription('Afficher la configuration'))
  .addSubcommand((subcommand) => subcommand.setName('games').setDescription('Modifier la liste des jeux'))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('roles')
      .setDescription('Rôles Organisateur / Joueur / Capitaine')
      .addRoleOption((option) => option.setName('organizer').setDescription('Rôle Organisateur'))
      .addRoleOption((option) => option.setName('player').setDescription('Rôle Joueur (attribué automatiquement)'))
      .addRoleOption((option) => option.setName('captain').setDescription('Rôle Capitaine (attribué automatiquement)'))
      .addBooleanOption((option) => option.setName('clear').setDescription('Retirer les rôles non renseignés')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('channels')
      .setDescription('Salons d’annonces, d’événements et de logs')
      .addChannelOption((option) => option.setName('announce').setDescription('Annonces').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addChannelOption((option) => option.setName('events').setDescription('Événements').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addChannelOption((option) => option.setName('logs').setDescription('Logs staff').addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((option) => option.setName('clear').setDescription('Retirer les salons non renseignés')),
  )
  .addSubcommand((subcommand) => subcommand.setName('timezone').setDescription('Fuseau horaire du serveur').addStringOption((option) => option.setName('value').setDescription('Ex. Europe/Paris, America/Montreal').setRequired(true)))
  .addSubcommand((subcommand) =>
    subcommand.setName('cards').setDescription('Modèle de carte par défaut').addStringOption((option) => option.setName('template').setDescription('Modèle').setRequired(true).addChoices(...CARD_TEMPLATE_IDS.map((id) => ({ name: CARD_TEMPLATES[id].label, value: id })))),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('team-creation')
      .setDescription('Qui peut créer des équipes')
      .addStringOption((option) => option.setName('who').setDescription('Autorisation').setRequired(true).addChoices({ name: 'Tous les membres', value: 'everyone' }, { name: 'Organisateurs uniquement', value: 'organizers' })),
  )
  .addSubcommand((subcommand) => subcommand.setName('reset').setDescription('Supprimer TOUTES les données Clutchify de ce serveur'));

export function configEmbed(guildSettings: Guild) {
  const channel = (id: string | null) => (id ? `<#${id}>` : '—');
  const role = (id: string | null) => (id ? `<@&${id}>` : '—');
  return brandEmbed()
    .setTitle('⚙️ Configuration Clutchify')
    .addFields(
      field('🎮 Jeux', guildSettings.games.length ? guildSettings.games.join(', ') : 'Tous acceptés', false),
      field('Organisateur', role(guildSettings.organizerRoleId)),
      field('Joueur (auto)', role(guildSettings.playerRoleId)),
      field('Capitaine (auto)', role(guildSettings.captainRoleId)),
      field('📣 Annonces', channel(guildSettings.announceChannelId)),
      field('📅 Événements', channel(guildSettings.eventChannelId)),
      field('🗂️ Logs', channel(guildSettings.logChannelId)),
      field('🕒 Fuseau', guildSettings.timezone),
      field('🃏 Carte par défaut', CARD_TEMPLATES[guildSettings.defaultCardTemplate as keyof typeof CARD_TEMPLATES]?.label ?? guildSettings.defaultCardTemplate),
      field('🛡️ Création d’équipes', guildSettings.memberTeamCreation ? 'Tous les membres' : 'Organisateurs'),
    );
}

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(context, interaction);
  assertLevel(actor, Level.GUILD_ADMIN, 'La configuration est réservée aux administrateurs du serveur.');
  const subcommandName = interaction.options.getSubcommand();
  let patch: GuildSettingsPatch | null = null;
  switch (subcommandName) {
    case 'show':
      await reply(interaction, { embeds: [configEmbed(guild)] });
      return;
    case 'games':
      await interaction.showModal(
        new ModalBuilder()
          .setCustomId(customId('config', 'games'))
          .setTitle('Jeux du serveur')
          .addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId('games').setLabel('Un jeu par ligne (vide = tous les jeux)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(800).setValue(guild.games.join('\n')),
            ),
          ),
      );
      return;
    case 'roles': {
      const clear = interaction.options.getBoolean('clear') ?? false;
      const pick = (name: string) => interaction.options.getRole(name)?.id ?? (clear ? null : undefined);
      patch = { organizerRoleId: pick('organizer'), playerRoleId: pick('player'), captainRoleId: pick('captain') };
      break;
    }
    case 'channels': {
      const clear = interaction.options.getBoolean('clear') ?? false;
      const pick = (name: string) => interaction.options.getChannel(name)?.id ?? (clear ? null : undefined);
      patch = { announceChannelId: pick('announce'), eventChannelId: pick('events'), logChannelId: pick('logs') };
      break;
    }
    case 'timezone':
      patch = { timezone: interaction.options.getString('value', true).trim() };
      break;
    case 'cards':
      patch = { defaultCardTemplate: interaction.options.getString('template', true) };
      break;
    case 'team-creation':
      patch = { memberTeamCreation: interaction.options.getString('who', true) === 'everyone' };
      break;
    case 'reset':
      await reply(interaction, {
        embeds: [warningEmbed('Supprimer toutes les données ?', 'Équipes, joueurs, tournois, matchs, statistiques, événements, récompenses et configuration de ce serveur seront **définitivement effacés**. Cette action est **irréversible**.')],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(customId('config', 'reset')).setLabel('Tout supprimer définitivement').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(customId('config', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
  }
  if (patch) {
    const updated = await updateGuildSettings(context.db, actor, patch);
    await reply(interaction, { content: '✅ Configuration mise à jour.', embeds: [configEmbed(updated)] });
  }
}

export const configCommand: SlashCommand = {
  data,
  defer: (interaction) => (interaction.options.getSubcommand() === 'games' ? false : 'ephemeral'),
  execute,
};

export const configComponents: ComponentHandler = {
  prefix: 'config',
  async handle(context, interaction, action) {
    const { actor } = await actorFrom(context, interaction);
    assertLevel(actor, Level.GUILD_ADMIN, 'La configuration est réservée aux administrateurs du serveur.');
    if (action === 'games' && interaction.isModalSubmit()) {
      const updated = await updateGuildSettings(context.db, actor, { games: interaction.fields.getTextInputValue('games').split(/[\n,]/) });
      await reply(interaction, { ephemeral: true, content: '✅ Jeux mis à jour.', embeds: [configEmbed(updated)] });
    } else if (action === 'reset' && interaction.isButton()) {
      await deleteGuildData(context.db, actor);
      await deleteTournamentFiles(context, actor.guildId);
      context.logger.warn({ guild: actor.guildId, by: actor.userId }, 'guild data reset');
      await interaction.update({ embeds: [successEmbed('Données supprimées', 'Toutes les données Clutchify de ce serveur ont été effacées. Relance `/setup` pour repartir de zéro.')], components: [] });
    } else if (action === 'abort' && interaction.isButton()) {
      await interaction.update({ embeds: [infoEmbed('Rien n’a été supprimé.')], components: [] });
    }
  },
};
