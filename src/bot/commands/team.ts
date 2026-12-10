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
import { cid, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, infoEmbed, pngAttachment, successEmbed, warningEmbed } from '../ui/embeds.js';
import { cardShareRow } from '../views/cardShare.js';
import { buildTeamHistory, buildTeamProfile, renderTeamCardFor, rosterText, teamButtons } from '../views/teamView.js';

const templateChoices = CARD_TEMPLATE_IDS.map((id) => ({ name: CARD_TEMPLATES[id].label, value: id }));
const roleChoices = (['player', 'substitute', 'coach', 'manager', 'staff'] as const).map((r) => ({ name: ROLE_LABELS[r], value: r }));

const data = new SlashCommandBuilder()
  .setName('team')
  .setDescription('Gérer les équipes')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('create')
      .setDescription('Créer une équipe (tu en deviens capitaine)')
      .addStringOption((o) => o.setName('name').setDescription('Nom de l’équipe').setRequired(true).setMaxLength(32).setMinLength(2))
      .addStringOption((o) => o.setName('game').setDescription('Jeu').setRequired(true).setAutocomplete(true).setMaxLength(40))
      .addStringOption((o) => o.setName('tag').setDescription('Tag court (2-5 caractères)').setMaxLength(5))
      .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(500))
      .addStringOption((o) => o.setName('color').setDescription('Couleur principale (#A855F7)').setMaxLength(7))
      .addStringOption((o) => o.setName('color2').setDescription('Couleur secondaire (#22D3EE)').setMaxLength(7))
      .addAttachmentOption((o) => o.setName('logo').setDescription('Logo (PNG/JPG/WEBP)'))
      .addAttachmentOption((o) => o.setName('banner').setDescription('Bannière'))
      .addUserOption((o) => o.setName('captain').setDescription('Capitaine (organisateurs uniquement)')),
  )
  .addSubcommand((s) =>
    s
      .setName('profile')
      .setDescription('Afficher la fiche d’une équipe')
      .addStringOption((o) => o.setName('team').setDescription('Équipe (par défaut : la tienne)').setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('edit')
      .setDescription('Modifier une équipe')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('name').setDescription('Nouveau nom').setMaxLength(32))
      .addStringOption((o) => o.setName('game').setDescription('Jeu').setAutocomplete(true))
      .addStringOption((o) => o.setName('tag').setDescription('Tag (« - » pour retirer)').setMaxLength(5))
      .addStringOption((o) => o.setName('description').setDescription('Description (« - » pour retirer)').setMaxLength(500))
      .addStringOption((o) => o.setName('color').setDescription('Couleur principale').setMaxLength(7))
      .addStringOption((o) => o.setName('color2').setDescription('Couleur secondaire').setMaxLength(7))
      .addAttachmentOption((o) => o.setName('logo').setDescription('Nouveau logo'))
      .addAttachmentOption((o) => o.setName('banner').setDescription('Nouvelle bannière')),
  )
  .addSubcommand((s) =>
    s
      .setName('delete')
      .setDescription('Dissoudre une équipe (confirmation demandée)')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('roster')
      .setDescription('Voir l’effectif')
      .addStringOption((o) => o.setName('team').setDescription('Équipe (par défaut : la tienne)').setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('add')
      .setDescription('Ajouter un membre')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('user').setDescription('Membre').setRequired(true))
      .addStringOption((o) => o.setName('role').setDescription('Rôle').setRequired(true).addChoices(...roleChoices)),
  )
  .addSubcommand((s) =>
    s
      .setName('remove')
      .setDescription('Retirer un membre')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('user').setDescription('Membre').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('role')
      .setDescription('Changer le rôle d’un membre')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('user').setDescription('Membre').setRequired(true))
      .addStringOption((o) => o.setName('role').setDescription('Nouveau rôle').setRequired(true).addChoices(...roleChoices)),
  )
  .addSubcommand((s) =>
    s
      .setName('captain')
      .setDescription('Nommer un nouveau capitaine')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true))
      .addUserOption((o) => o.setName('user').setDescription('Nouveau capitaine').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('leave')
      .setDescription('Quitter une équipe')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('history')
      .setDescription('Historique de l’équipe')
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('card')
      .setDescription('Générer la Team Card')
      .addStringOption((o) => o.setName('team').setDescription('Équipe (par défaut : la tienne)').setAutocomplete(true))
      .addStringOption((o) => o.setName('template').setDescription('Modèle').addChoices(...templateChoices)),
  )
  .addSubcommand((s) =>
    s
      .setName('list')
      .setDescription('Lister les équipes du serveur')
      .addStringOption((o) => o.setName('game').setDescription('Filtrer par jeu').setAutocomplete(true)),
  );

/** The team named in the option, or the caller's own roster team. */
async function teamOrOwn(ctx: AppContext, i: ChatInputCommandInteraction) {
  const v = i.options.getString('team');
  if (v) return findTeam(ctx.db, i.guildId!, v);
  const p = await getPlayerByUser(ctx.db, i.guildId!, i.user.id);
  const own = p ? rosterMembership(await getActiveMemberships(ctx.db, i.guildId!, p.id)) : undefined;
  if (!own) throw new UserError('Précise une équipe : tu ne fais partie d’aucun effectif.');
  return own.team;
}

const clear = (v: string | null) => (v === null ? undefined : v.trim() === '-' ? null : v);

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  switch (sub) {
    case 'create': {
      const captainUser = i.options.getUser('captain');
      const captainId = captainUser?.id ?? i.user.id;
      if (captainUser && !isOrganizer(actor)) throw new UserError('Seuls les organisateurs peuvent choisir un autre capitaine.');
      // A captain needs a profile: create a minimal one from their display name if missing.
      const display = captainUser ? captainUser.displayName : (i.member && 'displayName' in i.member ? i.member.displayName : i.user.displayName);
      await getOrCreatePlayer(ctx.db, actor.guildId, captainId, display);
      const logoMediaId = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('logo'), 'team_logo', i.user.id);
      const bannerMediaId = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('banner'), 'team_banner', i.user.id);
      const team = await createTeam(ctx.db, actor, {
        name: i.options.getString('name', true),
        game: i.options.getString('game', true),
        tag: i.options.getString('tag'),
        description: i.options.getString('description'),
        primaryColor: i.options.getString('color'),
        secondaryColor: i.options.getString('color2'),
        logoMediaId,
        bannerMediaId,
        captainUserId: captainId,
      });
      await syncMemberRoles(ctx, guild, [captainId]);
      const profile = await buildTeamProfile(ctx, team);
      await reply(i, { content: `🎉 L’équipe **${team.name}** est née ! Ajoute des joueurs avec \`/team add\`.`, ...profile, components: [teamButtons(team)] });
      return;
    }
    case 'profile': {
      const team = await teamOrOwn(ctx, i);
      const profile = await buildTeamProfile(ctx, team);
      await reply(i, { ...profile, components: [teamButtons(team)] });
      return;
    }
    case 'edit': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const logo = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('logo'), 'team_logo', i.user.id);
      const banner = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('banner'), 'team_banner', i.user.id);
      const updated = await updateTeam(ctx.db, actor, team.id, {
        name: i.options.getString('name') ?? undefined,
        game: i.options.getString('game') ?? undefined,
        tag: clear(i.options.getString('tag')),
        description: clear(i.options.getString('description')),
        primaryColor: clear(i.options.getString('color')),
        secondaryColor: clear(i.options.getString('color2')),
        logoMediaId: logo,
        bannerMediaId: banner,
      });
      const profile = await buildTeamProfile(ctx, updated);
      await reply(i, { content: '✅ Équipe mise à jour.', ...profile, components: [teamButtons(updated)] });
      return;
    }
    case 'delete': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      await reply(i, {
        embeds: [warningEmbed('Dissoudre l’équipe ?', `**${team.name}** sera dissoute et tous ses membres libérés. Ses résultats passés restent dans l’historique.\n\nCette action est **irréversible**.`)],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(cid('team', 'del', team.id)).setLabel('Dissoudre définitivement').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(cid('team', 'cancel')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    case 'roster': {
      const team = await teamOrOwn(ctx, i);
      const roster = await getRoster(ctx.db, team.id);
      await reply(i, { embeds: [brandEmbed(team.primaryColor ?? undefined).setTitle(`👥 Effectif — ${team.name}`).setDescription(rosterText(roster))] });
      return;
    }
    case 'add': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const user = i.options.getUser('user', true);
      if (user.bot) throw new UserError('Un bot ne peut pas rejoindre une équipe.');
      const member = await i.guild?.members.fetch(user.id).catch(() => null);
      await getOrCreatePlayer(ctx.db, actor.guildId, user.id, member?.displayName ?? user.displayName);
      const role = i.options.getString('role', true) as MemberRole;
      await addMember(ctx.db, actor, team.id, user.id, role);
      await syncMemberRoles(ctx, guild, [user.id]);
      await reply(i, { embeds: [successEmbed('Membre ajouté', `<@${user.id}> rejoint **${team.name}** en tant que ${ROLE_LABELS[role]}.`)], allowedMentions: { users: [user.id] } });
      return;
    }
    case 'remove': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const user = i.options.getUser('user', true);
      const p = await removeMember(ctx.db, actor, team.id, user.id);
      await syncMemberRoles(ctx, guild, [user.id]);
      await reply(i, { embeds: [successEmbed('Membre retiré', `**${p.competitiveName}** ne fait plus partie de **${team.name}**.`)] });
      return;
    }
    case 'role': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const user = i.options.getUser('user', true);
      const role = i.options.getString('role', true) as MemberRole;
      await changeMemberRole(ctx.db, actor, team.id, user.id, role);
      await syncMemberRoles(ctx, guild, [user.id]);
      await reply(i, { embeds: [successEmbed('Rôle modifié', `<@${user.id}> est désormais ${ROLE_LABELS[role]} de **${team.name}**.`)] });
      return;
    }
    case 'captain': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const user = i.options.getUser('user', true);
      const res = await setCaptain(ctx.db, actor, team.id, user.id);
      await syncMemberRoles(ctx, guild, [user.id, ...(res.previous ? [res.previous.userId] : [])]);
      await reply(i, { embeds: [successEmbed('Nouveau capitaine', `👑 **${res.next.competitiveName}** est le nouveau capitaine de **${team.name}**.`)] });
      return;
    }
    case 'leave': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      await removeMember(ctx.db, actor, team.id, i.user.id);
      await syncMemberRoles(ctx, guild, [i.user.id]);
      await reply(i, { embeds: [successEmbed('Équipe quittée', `Tu as quitté **${team.name}**.`)] });
      return;
    }
    case 'history': {
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      await reply(i, { embeds: [await buildTeamHistory(ctx, team)] });
      return;
    }
    case 'card': {
      const team = await teamOrOwn(ctx, i);
      const template = i.options.getString('template') ?? guild.defaultCardTemplate;
      const png = await renderTeamCardFor(ctx, team, template);
      await reply(i, {
        content: `🃏 Team Card **${team.name}** · modèle ${CARD_TEMPLATES[template as keyof typeof CARD_TEMPLATES]?.label ?? template}. Télécharge l’image ou publie-la dans le salon.`,
        files: [pngAttachment(png, `team-${team.name}-${template}`)],
        components: [cardShareRow('t', team.id, template)],
      });
      return;
    }
    case 'list': {
      const teams = await listTeams(ctx.db, actor.guildId, i.options.getString('game') ?? undefined);
      const lines = teams.slice(0, 40).map((t) => `• **${t.name}**${t.tag ? ` [${t.tag}]` : ''} · ${t.game}`);
      await reply(i, { embeds: [infoEmbed(`🛡️ Équipes (${teams.length})`, lines.join('\n') || '_Aucune équipe. Crée la première avec `/team create` !_')] });
      return;
    }
  }
}

export const teamCommand: SlashCommand = {
  data,
  defer: (i) => (['profile', 'roster', 'list', 'history', 'create'].includes(i.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (i) => i.options.getSubcommand() === 'card',
  execute,
};

/** Modal used by the setup wizard ("create your first team"). */
export function teamCreateModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(cid('team', 'create'))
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
  async handle(ctx, i, action, args) {
    const { actor, guild } = await actorFrom(ctx, i);
    switch (action) {
      case 'roster': {
        const team = await requireTeam(ctx.db, actor.guildId, args[0]!);
        await reply(i, { ephemeral: true, embeds: [brandEmbed(team.primaryColor ?? undefined).setTitle(`👥 Effectif — ${team.name}`).setDescription(rosterText(await getRoster(ctx.db, team.id)))] });
        return;
      }
      case 'history': {
        const team = await requireTeam(ctx.db, actor.guildId, args[0]!);
        await reply(i, { ephemeral: true, embeds: [await buildTeamHistory(ctx, team)] });
        return;
      }
      case 'card': {
        if (!i.isButton()) return;
        await i.deferReply({ flags: 64 });
        const team = await requireTeam(ctx.db, actor.guildId, args[0]!);
        const png = await renderTeamCardFor(ctx, team, guild.defaultCardTemplate);
        await reply(i, { files: [pngAttachment(png, `team-${team.name}`)], components: [cardShareRow('t', team.id, guild.defaultCardTemplate)] });
        return;
      }
      case 'del': {
        if (!i.isButton()) return;
        const res = await deleteTeam(ctx.db, actor, args[0]!);
        await i.update({ embeds: [successEmbed('Équipe dissoute', `**${res.team.name}** a été dissoute.`)], components: [] });
        await syncMemberRoles(ctx, guild, res.formerUserIds);
        return;
      }
      case 'cancel': {
        if (i.isButton()) await i.update({ embeds: [infoEmbed('Action annulée')], components: [] });
        return;
      }
      case 'createModal': {
        if (i.isButton()) await i.showModal(teamCreateModal());
        return;
      }
      case 'create': {
        if (!i.isModalSubmit()) return;
        await i.deferReply({ flags: 64 });
        const display = i.member && 'displayName' in i.member ? i.member.displayName : i.user.displayName;
        await getOrCreatePlayer(ctx.db, actor.guildId, i.user.id, display);
        const team = await createTeam(ctx.db, actor, {
          name: i.fields.getTextInputValue('name'),
          game: i.fields.getTextInputValue('game'),
          tag: i.fields.getTextInputValue('tag') || null,
          description: i.fields.getTextInputValue('description') || null,
        });
        await syncMemberRoles(ctx, guild, [i.user.id]);
        const profile = await buildTeamProfile(ctx, team);
        await reply(i, { content: `🎉 **${team.name}** est créée et tu en es le capitaine ! Ajoute des joueurs avec \`/team add\`.`, ...profile, components: [teamButtons(team)] });
        return;
      }
    }
  },
};
