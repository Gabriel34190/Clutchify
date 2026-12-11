import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ActionRowBuilder as Row,
  type MessageActionRowComponentBuilder,
  InteractionContextType,
} from 'discord.js';
import { BRAND } from '../../cards/theme.js';
import type { Guild } from '../../db/schema.js';
import { updateGuildSettings } from '../../services/guilds.js';
import { assertLevel, Level } from '../../services/permissions.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed } from '../ui/embeds.js';

export const POPULAR_GAMES = [
  'Valorant', 'League of Legends', 'Counter-Strike 2', 'Rocket League', 'Fortnite', 'Overwatch 2', 'Apex Legends', 'Rainbow Six Siege',
  'Dota 2', 'EA Sports FC', 'Call of Duty', 'Marvel Rivals', 'Street Fighter 6', 'Tekken 8', 'Super Smash Bros. Ultimate', 'Brawl Stars',
  'Clash Royale', 'Pokémon Unite', 'Hearthstone', 'Teamfight Tactics', 'Mobile Legends', 'PUBG', 'Trackmania', 'Deadlock',
];

const TOTAL = 7;

const PERMS: { flag: bigint; label: string; required: boolean; why: string }[] = [
  { flag: PermissionFlagsBits.ViewChannel, label: 'Voir les salons', required: true, why: 'lire les salons configurés' },
  { flag: PermissionFlagsBits.SendMessages, label: 'Envoyer des messages', required: true, why: 'annonces et rappels' },
  { flag: PermissionFlagsBits.EmbedLinks, label: 'Intégrer des liens', required: true, why: 'fiches et embeds' },
  { flag: PermissionFlagsBits.AttachFiles, label: 'Joindre des fichiers', required: true, why: 'cartes et brackets' },
  { flag: PermissionFlagsBits.ReadMessageHistory, label: 'Voir les anciens messages', required: false, why: 'mettre à jour le compteur des annonces d’événements' },
  { flag: PermissionFlagsBits.ManageRoles, label: 'Gérer les rôles', required: false, why: 'rôles Joueur / Capitaine automatiques' },
  { flag: PermissionFlagsBits.ManageEvents, label: 'Gérer les événements', required: false, why: 'événements Discord natifs' },
];

type Rows = Row<MessageActionRowComponentBuilder>[];

function nav(step: number, nextLabel = 'Suivant'): ActionRowBuilder<ButtonBuilder> {
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (step > 1) row.addComponents(new ButtonBuilder().setCustomId(customId('setup', 'step', step - 1)).setLabel('Retour').setEmoji('◀️').setStyle(ButtonStyle.Secondary));
  if (step < TOTAL) row.addComponents(new ButtonBuilder().setCustomId(customId('setup', 'step', step + 1)).setLabel(nextLabel).setEmoji('▶️').setStyle(ButtonStyle.Primary));
  else row.addComponents(new ButtonBuilder().setCustomId(customId('setup', 'done')).setLabel('Terminer').setEmoji('🏁').setStyle(ButtonStyle.Success));
  return row;
}

/** Renders one wizard step from the *current* saved configuration. */
export async function renderSetupStep(context: AppContext, guildSettings: Guild, step: number): Promise<{ embeds: ReturnType<typeof brandEmbed>[]; components: Rows }> {
  const embed = brandEmbed().setAuthor({ name: `Configuration Clutchify · étape ${step}/${TOTAL}` });
  const rows: Rows = [];
  switch (step) {
    case 1:
      embed.setTitle(`⚡ Bienvenue sur ${BRAND.name} !`).setDescription(
        `**${BRAND.slogan}**\n\nClutchify gère toute l’activité esport de ton serveur : équipes, profils joueurs, Player & Team Cards, tournois avec brackets automatiques, événements, statistiques et récompenses.\n\nCet assistant prend 2 minutes : permissions, jeux, rôles, salons, première équipe. Tu peux le relancer à tout moment avec \`/setup\` et tout modifier ensuite avec \`/config\`.`,
      );
      rows.push(nav(step, 'Commencer'));
      break;
    case 2: {
      const guild = await context.client.guilds.fetch(guildSettings.id);
      const botMember = guild.members.me ?? (await guild.members.fetchMe());
      const lines = PERMS.map((permission) => `${botMember.permissions.has(permission.flag) ? '✅' : permission.required ? '❌' : '⚠️'} **${permission.label}**${permission.required ? '' : ' _(optionnel)_'} — ${permission.why}`);
      const missing = PERMS.filter((permission) => permission.required && !botMember.permissions.has(permission.flag));
      embed.setTitle('🔐 Permissions du bot').setDescription(
        `${lines.join('\n')}\n\n${missing.length ? '❌ Il manque des permissions indispensables : ajuste le rôle du bot dans **Paramètres du serveur → Rôles**, puis reviens ici.' : '✅ Tout est en ordre pour l’essentiel.'}\n\nPour les rôles automatiques, place le rôle de Clutchify **au-dessus** des rôles Joueur / Capitaine.`,
      );
      rows.push(nav(step));
      break;
    }
    case 3:
      embed.setTitle('🎮 Jeux de ta communauté').setDescription(
        `Choisis les jeux pratiqués sur ce serveur (ils seront proposés lors de la création d’équipes et de tournois).\n\n**Sélection actuelle :** ${guildSettings.games.length ? guildSettings.games.join(', ') : '_aucun — tous les jeux sont acceptés_'}`,
      );
      rows.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(customId('setup', 'games'))
            .setPlaceholder('Jeux populaires')
            .setMinValues(0)
            .setMaxValues(POPULAR_GAMES.length)
            .addOptions(POPULAR_GAMES.map((name) => ({ label: name, value: name, default: guildSettings.games.includes(name) }))),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(customId('setup', 'gamesOther')).setLabel('Saisir d’autres jeux').setEmoji('✏️').setStyle(ButtonStyle.Secondary)),
        nav(step),
      );
      break;
    case 4:
      embed.setTitle('🛡️ Rôles').setDescription(
        [
          `**Organisateur** : ${guildSettings.organizerRoleId ? `<@&${guildSettings.organizerRoleId}>` : '_non défini_'} — crée tournois et événements, valide les résultats. Les administrateurs du serveur ont toujours ces droits.`,
          `**Joueur** _(optionnel)_ : ${guildSettings.playerRoleId ? `<@&${guildSettings.playerRoleId}>` : '_non défini_'} — attribué automatiquement aux membres d’un effectif.`,
          `**Capitaine** _(optionnel)_ : ${guildSettings.captainRoleId ? `<@&${guildSettings.captainRoleId}>` : '_non défini_'} — attribué automatiquement aux capitaines.`,
        ].join('\n\n'),
      );
      for (const [kind, placeholder] of [
        ['organizer', 'Rôle Organisateur'],
        ['player', 'Rôle Joueur (optionnel)'],
        ['captain', 'Rôle Capitaine (optionnel)'],
      ] as const) {
        rows.push(new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(new RoleSelectMenuBuilder().setCustomId(customId('setup', 'role', kind)).setPlaceholder(placeholder).setMinValues(0).setMaxValues(1)));
      }
      rows.push(nav(step));
      break;
    case 5:
      embed.setTitle('📣 Salons').setDescription(
        [
          `**Annonces** : ${guildSettings.announceChannelId ? `<#${guildSettings.announceChannelId}>` : '_non défini_'} — résultats, matchs prêts, champions.`,
          `**Événements** : ${guildSettings.eventChannelId ? `<#${guildSettings.eventChannelId}>` : '_non défini_'} — annonces d’événements et rappels.`,
          `**Logs staff** : ${guildSettings.logChannelId ? `<#${guildSettings.logChannelId}>` : '_non défini_'} — inscriptions à valider, litiges de score.`,
        ].join('\n\n'),
      );
      for (const [kind, placeholder] of [
        ['announce', 'Salon des annonces'],
        ['event', 'Salon des événements'],
        ['log', 'Salon des logs (privé, staff)'],
      ] as const) {
        rows.push(
          new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(
            new ChannelSelectMenuBuilder().setCustomId(customId('setup', 'chan', kind)).setPlaceholder(placeholder).setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setMinValues(0).setMaxValues(1),
          ),
        );
      }
      rows.push(nav(step));
      break;
    case 6:
      embed.setTitle('🛡️ Ta première équipe').setDescription('Crée une équipe maintenant (tu en seras le capitaine) ou passe cette étape. Les membres pourront ensuite créer la leur avec `/team create`, et compléter leur profil avec `/player register`.');
      rows.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(customId('team', 'createModal')).setLabel('Créer une équipe').setEmoji('➕').setStyle(ButtonStyle.Success)),
        nav(step, 'Passer / Suivant'),
      );
      break;
    case 7:
      embed.setTitle('🚀 Tout est prêt !').setDescription(
        [
          '**Équipes** — `/team create`, `/team add`, `/team profile`',
          '**Joueurs** — `/player register`, `/player profile`, `/player stats`',
          '**Cartes** — `/player card` et `/team card` (5 modèles : Classic, Pro, Elite, Legendary, Special Edition)',
          '**Tournois** — `/tournament create` → inscriptions par bouton → lancement automatique quand c’est complet → scores par bouton (📝 Déclarer un score)',
          '**Événements** — `/event create` avec inscriptions, rappels et événement Discord natif',
          '**Stats & badges** — `/leaderboard`, `/achievements`',
          '**Aide** — `/help` à tout moment',
        ].join('\n'),
      );
      rows.push(nav(step));
      break;
  }
  return { embeds: [embed], components: rows };
}

export const setupCommand: SlashCommand = {
  data: new SlashCommandBuilder().setName('setup').setDescription('Assistant de configuration de Clutchify (administrateurs)').setContexts(InteractionContextType.Guild).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  defer: () => 'ephemeral',
  async execute(context, interaction) {
    const { actor, guild } = await actorFrom(context, interaction);
    assertLevel(actor, Level.GUILD_ADMIN, 'La configuration est réservée aux administrateurs du serveur.');
    await reply(interaction, await renderSetupStep(context, guild, 1));
  },
};

function gamesModal(current: string[]): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId('setup', 'gamesModal'))
    .setTitle('Jeux du serveur')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId('games').setLabel('Un jeu par ligne (ou séparés par des virgules)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(800).setValue(current.join('\n')),
      ),
    );
}

export const setupComponents: ComponentHandler = {
  prefix: 'setup',
  async handle(context, interaction, action, args) {
    const { actor, guild } = await actorFrom(context, interaction);
    assertLevel(actor, Level.GUILD_ADMIN, 'La configuration est réservée aux administrateurs du serveur.');
    let guildSettings = guild;
    let step = 1;
    switch (action) {
      case 'step':
        step = Math.min(TOTAL, Math.max(1, Number(args[0]) || 1));
        break;
      case 'games':
        if (!interaction.isStringSelectMenu()) return;
        // Keep custom games that are not in the popular list.
        guildSettings = await updateGuildSettings(context.db, actor, { games: [...guild.games.filter((game) => !POPULAR_GAMES.includes(game)), ...interaction.values] });
        step = 3;
        break;
      case 'gamesOther':
        if (interaction.isButton()) await interaction.showModal(gamesModal(guild.games));
        return;
      case 'gamesModal':
        if (!interaction.isModalSubmit()) return;
        guildSettings = await updateGuildSettings(context.db, actor, { games: interaction.fields.getTextInputValue('games').split(/[\n,]/) });
        step = 3;
        break;
      case 'role': {
        if (!interaction.isRoleSelectMenu()) return;
        const value = interaction.values[0] ?? null;
        const key = ({ organizer: 'organizerRoleId', player: 'playerRoleId', captain: 'captainRoleId' } as const)[args[0] as 'organizer' | 'player' | 'captain'];
        if (!key) return;
        guildSettings = await updateGuildSettings(context.db, actor, { [key]: value });
        step = 4;
        break;
      }
      case 'chan': {
        if (!interaction.isChannelSelectMenu()) return;
        const value = interaction.values[0] ?? null;
        const key = ({ announce: 'announceChannelId', event: 'eventChannelId', log: 'logChannelId' } as const)[args[0] as 'announce' | 'event' | 'log'];
        if (!key) return;
        guildSettings = await updateGuildSettings(context.db, actor, { [key]: value });
        step = 5;
        break;
      }
      case 'done':
        await updateGuildSettings(context.db, actor, { setupCompleted: true });
        if (interaction.isButton()) await interaction.update({ embeds: [brandEmbed().setTitle('🏁 Configuration terminée').setDescription('Clutchify est prêt. Bon jeu ! Tape `/help` pour tout découvrir.')], components: [] });
        return;
      default:
        return;
    }
    const view = await renderSetupStep(context, guildSettings, step);
    // Fresh welcome button in a public channel → private wizard; otherwise update in place.
    if (interaction.isButton() && !interaction.message.flags.has('Ephemeral')) {
      await reply(interaction, { ...view, ephemeral: true });
      return;
    }
    if (interaction.isModalSubmit()) {
      if (interaction.isFromMessage()) await interaction.update(view);
      else await reply(interaction, { ...view, ephemeral: true });
      return;
    }
    await interaction.update(view);
  },
};
