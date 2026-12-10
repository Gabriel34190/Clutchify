import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type EmbedBuilder,
  type AttachmentBuilder,
  InteractionContextType,
} from 'discord.js';
import type { EventType, Guild, GuildEvent } from '../../db/schema.js';
import { UserError } from '../../lib/errors.js';
import { discordTime, parseUserDate } from '../../lib/time.js';
import {
  cancelEvent,
  completeEvent,
  createEvent,
  EVENT_TYPE_LABELS,
  getEvent,
  listRegistrations,
  listUpcomingEvents,
  registerForEvent,
  registrationCount,
  setEventDiscordRefs,
  unregisterFromEvent,
} from '../../services/events.js';
import { getMedia } from '../../services/media.js';
import { isOrganizer } from '../../services/permissions.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { postTo, resolveTextChannel, saveAttachment } from '../discord.js';
import { reply } from '../respond.js';
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, field, infoEmbed, pngAttachment, successEmbed, truncate, warningEmbed } from '../ui/embeds.js';

const typeChoices = (Object.keys(EVENT_TYPE_LABELS) as EventType[]).map((type) => ({ name: EVENT_TYPE_LABELS[type], value: type }));

const data = new SlashCommandBuilder()
  .setName('event')
  .setDescription('Événements communautaires')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('create')
      .setDescription('Créer un événement (organisateurs)')
      .addStringOption((option) => option.setName('type').setDescription('Type').setRequired(true).addChoices(...typeChoices))
      .addStringOption((option) => option.setName('name').setDescription('Nom').setRequired(true).setMinLength(3).setMaxLength(80))
      .addStringOption((option) => option.setName('starts_at').setDescription('Début : JJ/MM/AAAA HH:MM (heure du serveur)').setRequired(true))
      .addIntegerOption((option) => option.setName('duration').setDescription('Durée en minutes (défaut 120)').setMinValue(15).setMaxValue(10080))
      .addIntegerOption((option) => option.setName('capacity').setDescription('Nombre de places (vide = illimité)').setMinValue(1).setMaxValue(10000))
      .addStringOption((option) => option.setName('description').setDescription('Description').setMaxLength(1000))
      .addIntegerOption((option) =>
        option
          .setName('reminder')
          .setDescription('Rappel avant le début')
          .addChoices({ name: 'Aucun', value: 0 }, { name: '15 min', value: 15 }, { name: '1 h', value: 60 }, { name: '3 h', value: 180 }, { name: '24 h', value: 1440 }),
      )
      .addAttachmentOption((option) => option.setName('image').setDescription('Visuel de l’événement'))
      .addChannelOption((option) => option.setName('channel').setDescription('Salon d’annonce (défaut : salon événements configuré)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
  )
  .addSubcommand((subcommand) => subcommand.setName('list').setDescription('Événements à venir'))
  .addSubcommand((subcommand) => subcommand.setName('info').setDescription('Détails d’un événement').addStringOption((option) => option.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) => subcommand.setName('register').setDescription('S’inscrire').addStringOption((option) => option.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) => subcommand.setName('unregister').setDescription('Se désinscrire').addStringOption((option) => option.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) => subcommand.setName('participants').setDescription('Liste des inscrits').addStringOption((option) => option.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) => subcommand.setName('cancel').setDescription('Annuler un événement (organisateurs)').addStringOption((option) => option.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('complete')
      .setDescription('Clôturer un événement et attribuer le badge de participation (organisateurs)')
      .addStringOption((option) => option.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)),
  );

export function eventButtons(event: GuildEvent) {
  const open = event.status === 'scheduled';
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('ev', 'join', event.id)).setLabel('S’inscrire').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(!open),
    new ButtonBuilder().setCustomId(customId('ev', 'leave', event.id)).setLabel('Se désinscrire').setStyle(ButtonStyle.Secondary).setDisabled(!open),
    new ButtonBuilder().setCustomId(customId('ev', 'list', event.id)).setLabel('Participants').setEmoji('👥').setStyle(ButtonStyle.Secondary),
  );
}

export async function buildEventEmbed(context: AppContext, event: GuildEvent, withImage = true): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const count = await registrationCount(context.db, event.id);
  const status = event.status === 'cancelled' ? '🚫 **Annulé**' : event.status === 'completed' ? '🏁 **Terminé**' : `${discordTime(event.startsAt, 'R')}`;
  const embed = brandEmbed()
    .setTitle(`${EVENT_TYPE_LABELS[event.type]} — ${event.name}`)
    .setDescription(truncate(event.description ?? '', 2000) || null)
    .addFields(
      field('📅 Début', discordTime(event.startsAt, 'F')),
      field('⏱️ Fin', discordTime(event.endsAt, 't')),
      field('👥 Inscrits', event.capacity ? `${count}/${event.capacity}` : String(count)),
      field('Statut', status),
    );
  const files: AttachmentBuilder[] = [];
  if (withImage) {
    const media = await getMedia(context.db, event.guildId, event.imageMediaId);
    if (media) {
      files.push(pngAttachment(media.data, 'event'));
      embed.setImage('attachment://event.png');
    }
  }
  return { embeds: [embed], files };
}

/** Refreshes the announcement message (counter, status). Best effort. */
async function refreshAnnouncement(context: AppContext, event: GuildEvent): Promise<void> {
  if (!event.channelId || !event.messageId) return;
  try {
    const channel = await resolveTextChannel(context, event.guildId, event.channelId);
    const message = await channel?.messages.fetch(event.messageId);
    if (!message) return;
    const view = await buildEventEmbed(context, event, false);
    if (message.embeds[0]?.image) view.embeds[0]!.setImage(message.embeds[0].image.url);
    await message.edit({ embeds: view.embeds, components: [eventButtons(event)] });
  } catch (error) {
    context.logger.debug({ err: error }, 'event announcement refresh failed');
  }
}

/** Mirrors the event as a native Discord scheduled event when the bot is allowed to. */
async function createNativeEvent(context: AppContext, guildSettings: Guild, event: GuildEvent, channelName: string | null): Promise<string | null> {
  try {
    const guild = await context.client.guilds.fetch(guildSettings.id);
    const botMember = guild.members.me ?? (await guild.members.fetchMe());
    if (!botMember.permissions.has(PermissionFlagsBits.ManageEvents) && !botMember.permissions.has(PermissionFlagsBits.CreateEvents)) return null;
    const media = await getMedia(context.db, guildSettings.id, event.imageMediaId);
    const scheduledEvent = await guild.scheduledEvents.create({
      name: event.name.slice(0, 100),
      description: truncate(`${EVENT_TYPE_LABELS[event.type]}\n${event.description ?? ''}\nInscription via Clutchify : /event register`, 1000),
      scheduledStartTime: event.startsAt,
      scheduledEndTime: event.endsAt,
      privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
      entityType: GuildScheduledEventEntityType.External,
      entityMetadata: { location: channelName ? `Discord · #${channelName}` : 'Discord' },
      image: media?.data,
      reason: 'Clutchify : création d’événement',
    });
    return scheduledEvent.id;
  } catch (error) {
    context.logger.warn({ err: error }, 'native scheduled event creation failed');
    return null;
  }
}

async function cancelNativeEvent(context: AppContext, event: GuildEvent): Promise<void> {
  if (!event.discordEventId) return;
  try {
    const guild = await context.client.guilds.fetch(event.guildId);
    await guild.scheduledEvents.delete(event.discordEventId);
  } catch (error) {
    context.logger.debug({ err: error }, 'native scheduled event deletion failed');
  }
}

async function participantsEmbed(context: AppContext, event: GuildEvent) {
  const users = await listRegistrations(context.db, event.id);
  return infoEmbed(`👥 Inscrits — ${event.name} (${users.length}${event.capacity ? `/${event.capacity}` : ''})`, users.length ? truncate(users.map((userId, index) => `${index + 1}. <@${userId}>`).join('\n'), 4000) : '_Aucun inscrit pour le moment._');
}

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  const loadEvent = () => getEvent(context.db, actor.guildId, interaction.options.getString('event', true));
  switch (subcommandName) {
    case 'create': {
      if (!isOrganizer(actor)) throw new UserError('Seuls les organisateurs peuvent créer des événements.');
      const startsAt = parseUserDate(interaction.options.getString('starts_at', true), guild.timezone);
      const image = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('image'), 'event_image', interaction.user.id);
      const event = await createEvent(context.db, actor, {
        type: interaction.options.getString('type', true) as EventType,
        name: interaction.options.getString('name', true),
        startsAt,
        durationMinutes: interaction.options.getInteger('duration') ?? 120,
        capacity: interaction.options.getInteger('capacity'),
        description: interaction.options.getString('description'),
        reminderMinutes: interaction.options.getInteger('reminder') ?? 60,
        imageMediaId: image,
      });
      const channelId = interaction.options.getChannel('channel')?.id ?? guild.eventChannelId ?? interaction.channelId;
      const view = await buildEventEmbed(context, event);
      const messageId = await postTo(context, guild.id, channelId, { ...view, components: [eventButtons(event)] });
      const channel = messageId ? await resolveTextChannel(context, guild.id, channelId) : null;
      const discordEventId = await createNativeEvent(context, guild, event, channel && 'name' in channel ? channel.name : null);
      await setEventDiscordRefs(context.db, event.id, { channelId: messageId ? channelId : null, messageId, discordEventId });
      await reply(interaction, {
        embeds: [
          successEmbed(
            'Événement créé',
            `**${event.name}** · ${discordTime(event.startsAt, 'F')}\n${messageId ? `📣 Annonce publiée dans <#${channelId}>.` : '⚠️ Impossible de publier l’annonce (salon non configuré ou permissions manquantes).'}\n${discordEventId ? '📅 Événement Discord natif créé.' : 'ℹ️ Événement Discord natif non créé (permission « Gérer les événements » requise).'}${event.reminderMinutes ? `\n⏰ Rappel ${event.reminderMinutes} min avant.` : ''}`,
          ),
        ],
      });
      return;
    }
    case 'list': {
      const list = await listUpcomingEvents(context.db, actor.guildId);
      const lines = await Promise.all(list.map(async (upcomingEvent) => `• **${upcomingEvent.name}** · ${EVENT_TYPE_LABELS[upcomingEvent.type]} · ${discordTime(upcomingEvent.startsAt, 'f')} · ${await registrationCount(context.db, upcomingEvent.id)}${upcomingEvent.capacity ? `/${upcomingEvent.capacity}` : ''} inscrit(s)`));
      await reply(interaction, { embeds: [infoEmbed('📅 Événements à venir', lines.join('\n') || '_Aucun événement programmé._')] });
      return;
    }
    case 'info': {
      const event = await loadEvent();
      await reply(interaction, { ...(await buildEventEmbed(context, event)), components: [eventButtons(event)] });
      return;
    }
    case 'register': {
      const result = await registerForEvent(context.db, actor, (await loadEvent()).id);
      await refreshAnnouncement(context, result.event);
      await reply(interaction, { embeds: [successEmbed('Inscription confirmée', `Tu participes à **${result.event.name}** (${discordTime(result.event.startsAt, 'F')}).`)] });
      return;
    }
    case 'unregister': {
      const result = await unregisterFromEvent(context.db, actor, (await loadEvent()).id);
      await refreshAnnouncement(context, result.event);
      await reply(interaction, { embeds: [successEmbed('Désinscription', `Tu ne participes plus à **${result.event.name}**.`)] });
      return;
    }
    case 'participants': {
      await reply(interaction, { embeds: [await participantsEmbed(context, await loadEvent())] });
      return;
    }
    case 'cancel': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const event = await loadEvent();
      await reply(interaction, {
        embeds: [warningEmbed(`Annuler ${event.name} ?`, 'Les inscrits seront prévenus dans le salon de l’événement. Action **irréversible**.')],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(customId('ev', 'cancel', event.id)).setLabel('Annuler l’événement').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(customId('ev', 'abort')).setLabel('Retour').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    case 'complete': {
      const result = await completeEvent(context.db, actor, (await loadEvent()).id);
      await refreshAnnouncement(context, result.event);
      await reply(interaction, { embeds: [successEmbed('Événement clôturé', `**${result.event.name}** est terminé. Badge « Présent ! » attribué à ${result.awarded} joueur(s) ayant un profil.`)] });
      return;
    }
  }
}

export const eventCommand: SlashCommand = {
  data,
  defer: (interaction) => (['list', 'info', 'participants'].includes(interaction.options.getSubcommand()) ? 'public' : 'ephemeral'),
  execute,
};

export const eventComponents: ComponentHandler = {
  prefix: 'ev',
  async handle(context, interaction, action, args) {
    if (!interaction.isButton()) return;
    const { actor } = await actorFrom(context, interaction);
    switch (action) {
      case 'join': {
        const result = await registerForEvent(context.db, actor, args[0]!);
        await reply(interaction, { ephemeral: true, embeds: [successEmbed('Inscription confirmée', `Tu participes à **${result.event.name}** (${discordTime(result.event.startsAt, 'F')}).`)] });
        await refreshAnnouncement(context, result.event);
        return;
      }
      case 'leave': {
        const result = await unregisterFromEvent(context.db, actor, args[0]!);
        await reply(interaction, { ephemeral: true, embeds: [successEmbed('Désinscription', `Tu ne participes plus à **${result.event.name}**.`)] });
        await refreshAnnouncement(context, result.event);
        return;
      }
      case 'list': {
        await reply(interaction, { ephemeral: true, embeds: [await participantsEmbed(context, await getEvent(context.db, actor.guildId, args[0]!))] });
        return;
      }
      case 'cancel': {
        const result = await cancelEvent(context.db, actor, args[0]!);
        await interaction.update({ embeds: [successEmbed('Événement annulé', `**${result.event.name}** a été annulé.`)], components: [] });
        await refreshAnnouncement(context, result.event);
        await cancelNativeEvent(context, result.event);
        if (result.event.channelId && result.participants.length) {
          const mentions = result.participants.slice(0, 80);
          await postTo(context, result.event.guildId, result.event.channelId, {
            content: `🚫 **${result.event.name}** est annulé. ${mentions.map((userId) => `<@${userId}>`).join(' ')}`,
            allowedMentions: { users: mentions },
          });
        }
        return;
      }
      case 'abort': {
        await interaction.update({ embeds: [infoEmbed('Action annulée')], components: [] });
        return;
      }
    }
  },
};
