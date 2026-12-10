import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  InteractionContextType,
} from 'discord.js';
import { CARD_TEMPLATE_IDS, CARD_TEMPLATES } from '../../cards/templates.js';
import type { MemberRole } from '../../db/schema.js';
import { UserError } from '../../lib/errors.js';
import { isOrganizer } from '../../services/permissions.js';
import { getOrCreatePlayer, getActiveMemberships, getPlayerByUser, rosterMembership } from '../../services/players.js';
import {
  addMember,
  changeMemberRole,
  createTeam,
  deleteTeam,
  findTeam,
  getRoster,
  listTeams,
  removeMember,
  requireTeam,
  ROLE_LABELS,
  setCaptain,
  updateTeam,
} from '../../services/teams.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { saveAttachment, syncMemberRoles } from '../discord.js';
import { reply } from '../respond.js';
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, infoEmbed, pngAttachment, successEmbed, warningEmbed } from '../ui/embeds.js';
import { cardShareRow } from '../views/cardShare.js';
import { buildTeamHistory, buildTeamProfile, renderTeamCardFor, rosterText, teamButtons } from '../views/teamView.js';

const templateChoices = CARD_TEMPLATE_IDS.map((id) => ({ name: CARD_TEMPLATES[id].label, value: id }));
const roleChoices = (['player', 'substitute', 'coach', 'manager', 'staff'] as const).map((role) => ({ name: ROLE_LABELS[role], value: role }));

const data = new SlashCommandBuilder()
  .setName('team')
  .setDescription('Gérer les équipes')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('create')
      .setDescription('Créer une équipe (tu en deviens capitaine)')
      .addStringOption((option) => option.setName('name').setDescription('Nom de l’équipe').setRequired(true).setMaxLength(32).setMinLength(2))
      .addStringOption((option) => option.setName('game').setDescription('Jeu').setRequired(true).setAutocomplete(true).setMaxLength(40))
      .addStringOption((option) => option.setName('tag').setDescription('Tag court (2-5 caractères)').setMaxLength(5))
      .addStringOption((option) => option.setName('description').setDescription('Description').setMaxLength(500))
      .addStringOption((option) => option.setName('color').setDescription('Couleur principale (#A855F7)').setMaxLength(7))
      .addStringOption((option) => option.setName('color2').setDescription('Couleur secondaire (#22D3EE)').setMaxLength(7))
      .addAttachmentOption((option) => option.setName('logo').setDescription('Logo (PNG/JPG/WEBP)'))
      .addAttachmentOption((option) => option.setName('banner').setDescription('Bannière'))
      .addUserOption((option) => option.setName('captain').setDescription('Capitaine (organisateurs uniquement)')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('profile')
      .setDescription('Afficher la fiche d’une équipe')
      .addStringOption((option) => option.setName('team').setDescription('Équipe (par défaut : la tienne)').setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('edit')
      .setDescription('Modifier une équipe')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('name').setDescription('Nouveau nom').setMaxLength(32))
      .addStringOption((option) => option.setName('game').setDescription('Jeu').setAutocomplete(true))
      .addStringOption((option) => option.setName('tag').setDescription('Tag (« - » pour retirer)').setMaxLength(5))
      .addStringOption((option) => option.setName('description').setDescription('Description (« - » pour retirer)').setMaxLength(500))
      .addStringOption((option) => option.setName('color').setDescription('Couleur principale').setMaxLength(7))
      .addStringOption((option) => option.setName('color2').setDescription('Couleur secondaire').setMaxLength(7))
      .addAttachmentOption((option) => option.setName('logo').setDescription('Nouveau logo'))
      .addAttachmentOption((option) => option.setName('banner').setDescription('Nouvelle bannière')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('delete')
      .setDescription('Dissoudre une équipe (confirmation demandée)')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('roster')
      .setDescription('Voir l’effectif')
      .addStringOption((option) => option.setName('team').setDescription('Équipe (par défaut : la tienne)').setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('add')
      .setDescription('Ajouter un membre')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((option) => option.setName('user').setDescription('Membre').setRequired(true))
      .addStringOption((option) => option.setName('role').setDescription('Rôle').setRequired(true).addChoices(...roleChoices)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('remove')
      .setDescription('Retirer un membre')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((option) => option.setName('user').setDescription('Membre').setRequired(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('role')
      .setDescription('Changer le rôle d’un membre')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((option) => option.setName('user').setDescription('Membre').setRequired(true))
      .addStringOption((option) => option.setName('role').setDescription('Nouveau rôle').setRequired(true).addChoices(...roleChoices)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('captain')
      .setDescription('Nommer un nouveau capitaine')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((option) => option.setName('user').setDescription('Nouveau capitaine').setRequired(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('leave')
      .setDescription('Quitter une équipe')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('history')
      .setDescription('Historique de l’équipe')
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('card')
      .setDescription('Générer la Team Card')
      .addStringOption((option) => option.setName('team').setDescription('Équipe (par défaut : la tienne)').setAutocomplete(true))
      .addStringOption((option) => option.setName('template').setDescription('Modèle').addChoices(...templateChoices)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('list')
      .setDescription('Lister les équipes du serveur')
      .addStringOption((option) => option.setName('game').setDescription('Filtrer par jeu').setAutocomplete(true)),
  );

/** The team named in the option, or the caller's own roster team. */
async function teamOrOwn(context: AppContext, interaction: ChatInputCommandInteraction) {
  const teamInput = interaction.options.getString('team');
  if (teamInput) return findTeam(context.db, interaction.guildId!, teamInput);
  const player = await getPlayerByUser(context.db, interaction.guildId!, interaction.user.id);
  const own = player ? rosterMembership(await getActiveMemberships(context.db, interaction.guildId!, player.id)) : undefined;
  if (!own) throw new UserError('Précise une équipe : tu ne fais partie d’aucun effectif.');
  return own.team;
}

const clear = (value: string | null) => (value === null ? undefined : value.trim() === '-' ? null : value);

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  switch (subcommandName) {
    case 'create': {
      const captainUser = interaction.options.getUser('captain');
      const captainId = captainUser?.id ?? interaction.user.id;
      if (captainUser && !isOrganizer(actor)) throw new UserError('Seuls les organisateurs peuvent choisir un autre capitaine.');
      // A captain needs a profile: create a minimal one from their display name if missing.
      const display = captainUser ? captainUser.displayName : (interaction.member && 'displayName' in interaction.member ? interaction.member.displayName : interaction.user.displayName);
      await getOrCreatePlayer(context.db, actor.guildId, captainId, display);
      const logoMediaId = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('logo'), 'team_logo', interaction.user.id);
      const bannerMediaId = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('banner'), 'team_banner', interaction.user.id);
      const team = await createTeam(context.db, actor, {
        name: interaction.options.getString('name', true),
        game: interaction.options.getString('game', true),
        tag: interaction.options.getString('tag'),
        description: interaction.options.getString('description'),
        primaryColor: interaction.options.getString('color'),
        secondaryColor: interaction.options.getString('color2'),
        logoMediaId,
        bannerMediaId,
        captainUserId: captainId,
      });
      await syncMemberRoles(context, guild, [captainId]);
      const profile = await buildTeamProfile(context, team);
      await reply(interaction, { content: `🎉 L’équipe **${team.name}** est née ! Ajoute des joueurs avec \`/team add\`.`, ...profile, components: [teamButtons(team)] });
      return;
    }
    case 'profile': {
      const team = await teamOrOwn(context, interaction);
      const profile = await buildTeamProfile(context, team);
      await reply(interaction, { ...profile, components: [teamButtons(team)] });
      return;
    }
    case 'edit': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const logo = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('logo'), 'team_logo', interaction.user.id);
      const banner = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('banner'), 'team_banner', interaction.user.id);
      const updated = await updateTeam(context.db, actor, team.id, {
        name: interaction.options.getString('name') ?? undefined,
        game: interaction.options.getString('game') ?? undefined,
        tag: clear(interaction.options.getString('tag')),
        description: clear(interaction.options.getString('description')),
        primaryColor: clear(interaction.options.getString('color')),
        secondaryColor: clear(interaction.options.getString('color2')),
        logoMediaId: logo,
        bannerMediaId: banner,
      });
      const profile = await buildTeamProfile(context, updated);
      await reply(interaction, { content: '✅ Équipe mise à jour.', ...profile, components: [teamButtons(updated)] });
      return;
    }
    case 'delete': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      await reply(interaction, {
        embeds: [warningEmbed('Dissoudre l’équipe ?', `**${team.name}** sera dissoute et tous ses membres libérés. Ses résultats passés restent dans l’historique.\n\nCette action est **irréversible**.`)],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(customId('team', 'del', team.id)).setLabel('Dissoudre définitivement').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(customId('team', 'cancel')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    case 'roster': {
      const team = await teamOrOwn(context, interaction);
      const roster = await getRoster(context.db, team.id);
      await reply(interaction, { embeds: [brandEmbed(team.primaryColor ?? undefined).setTitle(`👥 Effectif — ${team.name}`).setDescription(rosterText(roster))] });
      return;
    }
    case 'add': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const user = interaction.options.getUser('user', true);
      if (user.bot) throw new UserError('Un bot ne peut pas rejoindre une équipe.');
      const member = await interaction.guild?.members.fetch(user.id).catch(() => null);
      await getOrCreatePlayer(context.db, actor.guildId, user.id, member?.displayName ?? user.displayName);
      const role = interaction.options.getString('role', true) as MemberRole;
      await addMember(context.db, actor, team.id, user.id, role);
      await syncMemberRoles(context, guild, [user.id]);
      await reply(interaction, { embeds: [successEmbed('Membre ajouté', `<@${user.id}> rejoint **${team.name}** en tant que ${ROLE_LABELS[role]}.`)], allowedMentions: { users: [user.id] } });
      return;
    }
    case 'remove': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const user = interaction.options.getUser('user', true);
      const removed = await removeMember(context.db, actor, team.id, user.id);
      await syncMemberRoles(context, guild, [user.id]);
      await reply(interaction, { embeds: [successEmbed('Membre retiré', `**${removed.competitiveName}** ne fait plus partie de **${team.name}**.`)] });
      return;
    }
    case 'role': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const user = interaction.options.getUser('user', true);
      const role = interaction.options.getString('role', true) as MemberRole;
      await changeMemberRole(context.db, actor, team.id, user.id, role);
      await syncMemberRoles(context, guild, [user.id]);
      await reply(interaction, { embeds: [successEmbed('Rôle modifié', `<@${user.id}> est désormais ${ROLE_LABELS[role]} de **${team.name}**.`)] });
      return;
    }
    case 'captain': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const user = interaction.options.getUser('user', true);
      const captaincy = await setCaptain(context.db, actor, team.id, user.id);
      await syncMemberRoles(context, guild, [user.id, ...(captaincy.previous ? [captaincy.previous.userId] : [])]);
      await reply(interaction, { embeds: [successEmbed('Nouveau capitaine', `👑 **${captaincy.next.competitiveName}** est le nouveau capitaine de **${team.name}**.`)] });
      return;
    }
    case 'leave': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      await removeMember(context.db, actor, team.id, interaction.user.id);
      await syncMemberRoles(context, guild, [interaction.user.id]);
      await reply(interaction, { embeds: [successEmbed('Équipe quittée', `Tu as quitté **${team.name}**.`)] });
      return;
    }
    case 'history': {
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      await reply(interaction, { embeds: [await buildTeamHistory(context, team)] });
      return;
    }
    case 'card': {
      const team = await teamOrOwn(context, interaction);
      const template = interaction.options.getString('template') ?? guild.defaultCardTemplate;
      const png = await renderTeamCardFor(context, team, template);
      await reply(interaction, {
        content: `🃏 Team Card **${team.name}** · modèle ${CARD_TEMPLATES[template as keyof typeof CARD_TEMPLATES]?.label ?? template}. Télécharge l’image ou publie-la dans le salon.`,
        files: [pngAttachment(png, `team-${team.name}-${template}`)],
        components: [cardShareRow('t', team.id, template)],
      });
      return;
    }
    case 'list': {
      const teams = await listTeams(context.db, actor.guildId, interaction.options.getString('game') ?? undefined);
      const lines = teams.slice(0, 40).map((team) => `• **${team.name}**${team.tag ? ` [${team.tag}]` : ''} · ${team.game}`);
      await reply(interaction, { embeds: [infoEmbed(`🛡️ Équipes (${teams.length})`, lines.join('\n') || '_Aucune équipe. Crée la première avec `/team create` !_')] });
      return;
    }
  }
}

export const teamCommand: SlashCommand = {
  data,
  defer: (interaction) => (['profile', 'roster', 'list', 'history', 'create'].includes(interaction.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (interaction) => interaction.options.getSubcommand() === 'card',
  execute,
};

/** Modal used by the setup wizard ("create your first team"). */
export function teamCreateModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId('team', 'create'))
    .setTitle('Créer une équipe')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Nom de l’équipe').setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(32).setRequired(true)),
      new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('game').setLabel('Jeu').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true)),
      new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('tag').setLabel('Tag (optionnel, 2-5 caractères)').setStyle(TextInputStyle.Short).setMaxLength(5).setRequired(false)),
      new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId('description').setLabel('Description (optionnelle)').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false)),
    );
}

export const teamComponents: ComponentHandler = {
  prefix: 'team',
  async handle(context, interaction, action, args) {
    const { actor, guild } = await actorFrom(context, interaction);
    switch (action) {
      case 'roster': {
        const team = await requireTeam(context.db, actor.guildId, args[0]!);
        await reply(interaction, { ephemeral: true, embeds: [brandEmbed(team.primaryColor ?? undefined).setTitle(`👥 Effectif — ${team.name}`).setDescription(rosterText(await getRoster(context.db, team.id)))] });
        return;
      }
      case 'history': {
        const team = await requireTeam(context.db, actor.guildId, args[0]!);
        await reply(interaction, { ephemeral: true, embeds: [await buildTeamHistory(context, team)] });
        return;
      }
      case 'card': {
        if (!interaction.isButton()) return;
        await interaction.deferReply({ flags: 64 });
        const team = await requireTeam(context.db, actor.guildId, args[0]!);
        const png = await renderTeamCardFor(context, team, guild.defaultCardTemplate);
        await reply(interaction, { files: [pngAttachment(png, `team-${team.name}`)], components: [cardShareRow('t', team.id, guild.defaultCardTemplate)] });
        return;
      }
      case 'del': {
        if (!interaction.isButton()) return;
        const deleted = await deleteTeam(context.db, actor, args[0]!);
        await interaction.update({ embeds: [successEmbed('Équipe dissoute', `**${deleted.team.name}** a été dissoute.`)], components: [] });
        await syncMemberRoles(context, guild, deleted.formerUserIds);
        return;
      }
      case 'cancel': {
        if (interaction.isButton()) await interaction.update({ embeds: [infoEmbed('Action annulée')], components: [] });
        return;
      }
      case 'createModal': {
        if (interaction.isButton()) await interaction.showModal(teamCreateModal());
        return;
      }
      case 'create': {
        if (!interaction.isModalSubmit()) return;
        await interaction.deferReply({ flags: 64 });
        const display = interaction.member && 'displayName' in interaction.member ? interaction.member.displayName : interaction.user.displayName;
        await getOrCreatePlayer(context.db, actor.guildId, interaction.user.id, display);
        const team = await createTeam(context.db, actor, {
          name: interaction.fields.getTextInputValue('name'),
          game: interaction.fields.getTextInputValue('game'),
          tag: interaction.fields.getTextInputValue('tag') || null,
          description: interaction.fields.getTextInputValue('description') || null,
        });
        await syncMemberRoles(context, guild, [interaction.user.id]);
        const profile = await buildTeamProfile(context, team);
        await reply(interaction, { content: `🎉 **${team.name}** est créée et tu en es le capitaine ! Ajoute des joueurs avec \`/team add\`.`, ...profile, components: [teamButtons(team)] });
        return;
      }
    }
  },
};
