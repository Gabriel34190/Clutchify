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
import { cid, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, field, infoEmbed, successEmbed, warningEmbed } from '../ui/embeds.js';

const data = new SlashCommandBuilder()
  .setName('config')
  .setDescription('Configuration de Clutchify (administrateurs)')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((s) => s.setName('show').setDescription('Afficher la configuration'))
  .addSubcommand((s) => s.setName('games').setDescription('Modifier la liste des jeux'))
  .addSubcommand((s) =>
    s
      .setName('roles')
      .setDescription('Rôles Organisateur / Joueur / Capitaine')
      .addRoleOption((o) => o.setName('organizer').setDescription('Rôle Organisateur'))
      .addRoleOption((o) => o.setName('player').setDescription('Rôle Joueur (attribué automatiquement)'))
      .addRoleOption((o) => o.setName('captain').setDescription('Rôle Capitaine (attribué automatiquement)'))
      .addBooleanOption((o) => o.setName('clear').setDescription('Retirer les rôles non renseignés')),
  )
  .addSubcommand((s) =>
    s
      .setName('channels')
      .setDescription('Salons d’annonces, d’événements et de logs')
      .addChannelOption((o) => o.setName('announce').setDescription('Annonces').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addChannelOption((o) => o.setName('events').setDescription('Événements').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addChannelOption((o) => o.setName('logs').setDescription('Logs staff').addChannelTypes(ChannelType.GuildText))
      .addBooleanOption((o) => o.setName('clear').setDescription('Retirer les salons non renseignés')),
  )
  .addSubcommand((s) => s.setName('timezone').setDescription('Fuseau horaire du serveur').addStringOption((o) => o.setName('value').setDescription('Ex. Europe/Paris, America/Montreal').setRequired(true)))
  .addSubcommand((s) =>
    s.setName('cards').setDescription('Modèle de carte par défaut').addStringOption((o) => o.setName('template').setDescription('Modèle').setRequired(true).addChoices(...CARD_TEMPLATE_IDS.map((id) => ({ name: CARD_TEMPLATES[id].label, value: id })))),
  )
  .addSubcommand((s) =>
    s
      .setName('team-creation')
      .setDescription('Qui peut créer des équipes')
      .addStringOption((o) => o.setName('who').setDescription('Autorisation').setRequired(true).addChoices({ name: 'Tous les membres', value: 'everyone' }, { name: 'Organisateurs uniquement', value: 'organizers' })),
  )
  .addSubcommand((s) => s.setName('reset').setDescription('Supprimer TOUTES les données Clutchify de ce serveur'));

export function configEmbed(g: Guild) {
  const ch = (id: string | null) => (id ? `<#${id}>` : '—');
  const role = (id: string | null) => (id ? `<@&${id}>` : '—');
  return brandEmbed()
    .setTitle('⚙️ Configuration Clutchify')
    .addFields(
      field('🎮 Jeux', g.games.length ? g.games.join(', ') : 'Tous acceptés', false),
      field('Organisateur', role(g.organizerRoleId)),
      field('Joueur (auto)', role(g.playerRoleId)),
      field('Capitaine (auto)', role(g.captainRoleId)),
      field('📣 Annonces', ch(g.announceChannelId)),
      field('📅 Événements', ch(g.eventChannelId)),
      field('🗂️ Logs', ch(g.logChannelId)),
      field('🕒 Fuseau', g.timezone),
      field('🃏 Carte par défaut', CARD_TEMPLATES[g.defaultCardTemplate as keyof typeof CARD_TEMPLATES]?.label ?? g.defaultCardTemplate),
      field('🛡️ Création d’équipes', g.memberTeamCreation ? 'Tous les membres' : 'Organisateurs'),
    );
}

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(ctx, i);
  assertLevel(actor, Level.GUILD_ADMIN, 'La configuration est réservée aux administrateurs du serveur.');
  const sub = i.options.getSubcommand();
  let patch: GuildSettingsPatch | null = null;
  switch (sub) {
    case 'show':
      await reply(i, { embeds: [configEmbed(guild)] });
      return;
    case 'games':
      await i.showModal(
        new ModalBuilder()
          .setCustomId(cid('config', 'games'))
          .setTitle('Jeux du serveur')
          .addComponents(
            new ActionRowBuilder<TextInputBuilder>().addComponents(
              new TextInputBuilder().setCustomId('games').setLabel('Un jeu par ligne (vide = tous les jeux)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(800).setValue(guild.games.join('\n')),
            ),
          ),
      );
      return;
    case 'roles': {
      const clear = i.options.getBoolean('clear') ?? false;
      const pick = (name: string) => i.options.getRole(name)?.id ?? (clear ? null : undefined);
      patch = { organizerRoleId: pick('organizer'), playerRoleId: pick('player'), captainRoleId: pick('captain') };
      break;
    }
    case 'channels': {
      const clear = i.options.getBoolean('clear') ?? false;
      const pick = (name: string) => i.options.getChannel(name)?.id ?? (clear ? null : undefined);
      patch = { announceChannelId: pick('announce'), eventChannelId: pick('events'), logChannelId: pick('logs') };
      break;
    }
    case 'timezone':
      patch = { timezone: i.options.getString('value', true).trim() };
      break;
    case 'cards':
      patch = { defaultCardTemplate: i.options.getString('template', true) };
      break;
    case 'team-creation':
      patch = { memberTeamCreation: i.options.getString('who', true) === 'everyone' };
      break;
    case 'reset':
      await reply(i, {
        embeds: [warningEmbed('Supprimer toutes les données ?', 'Équipes, joueurs, tournois, matchs, statistiques, événements, récompenses et configuration de ce serveur seront **définitivement effacés**. Cette action est **irréversible**.')],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(cid('config', 'reset')).setLabel('Tout supprimer définitivement').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(cid('config', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
  }
  if (patch) {
    const updated = await updateGuildSettings(ctx.db, actor, patch);
    await reply(i, { content: '✅ Configuration mise à jour.', embeds: [configEmbed(updated)] });
  }
}

export const configCommand: SlashCommand = {
  data,
  defer: (i) => (i.options.getSubcommand() === 'games' ? false : 'ephemeral'),
  execute,
};

export const configComponents: ComponentHandler = {
  prefix: 'config',
  async handle(ctx, i, action) {
    const { actor } = await actorFrom(ctx, i);
    assertLevel(actor, Level.GUILD_ADMIN, 'La configuration est réservée aux administrateurs du serveur.');
    if (action === 'games' && i.isModalSubmit()) {
      const updated = await updateGuildSettings(ctx.db, actor, { games: i.fields.getTextInputValue('games').split(/[\n,]/) });
      await reply(i, { ephemeral: true, content: '✅ Jeux mis à jour.', embeds: [configEmbed(updated)] });
    } else if (action === 'reset' && i.isButton()) {
      await deleteGuildData(ctx.db, actor);
      await deleteTournamentFiles(ctx, actor.guildId);
      ctx.logger.warn({ guild: actor.guildId, by: actor.userId }, 'guild data reset');
      await i.update({ embeds: [successEmbed('Données supprimées', 'Toutes les données Clutchify de ce serveur ont été effacées. Relance `/setup` pour repartir de zéro.')], components: [] });
    } else if (action === 'abort' && i.isButton()) {
      await i.update({ embeds: [infoEmbed('Rien n’a été supprimé.')], components: [] });
    }
  },
};
