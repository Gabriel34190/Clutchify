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
import { cid, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, field, infoEmbed, pngAttachment, successEmbed, truncate, warningEmbed } from '../ui/embeds.js';

const typeChoices = (Object.keys(EVENT_TYPE_LABELS) as EventType[]).map((t) => ({ name: EVENT_TYPE_LABELS[t], value: t }));

const data = new SlashCommandBuilder()
  .setName('event')
  .setDescription('Événements communautaires')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('create')
      .setDescription('Créer un événement (organisateurs)')
      .addStringOption((o) => o.setName('type').setDescription('Type').setRequired(true).addChoices(...typeChoices))
      .addStringOption((o) => o.setName('name').setDescription('Nom').setRequired(true).setMinLength(3).setMaxLength(80))
      .addStringOption((o) => o.setName('starts_at').setDescription('Début : JJ/MM/AAAA HH:MM (heure du serveur)').setRequired(true))
      .addIntegerOption((o) => o.setName('duration').setDescription('Durée en minutes (défaut 120)').setMinValue(15).setMaxValue(10080))
      .addIntegerOption((o) => o.setName('capacity').setDescription('Nombre de places (vide = illimité)').setMinValue(1).setMaxValue(10000))
      .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(1000))
      .addIntegerOption((o) =>
        o
          .setName('reminder')
          .setDescription('Rappel avant le début')
          .addChoices({ name: 'Aucun', value: 0 }, { name: '15 min', value: 15 }, { name: '1 h', value: 60 }, { name: '3 h', value: 180 }, { name: '24 h', value: 1440 }),
      )
      .addAttachmentOption((o) => o.setName('image').setDescription('Visuel de l’événement'))
      .addChannelOption((o) => o.setName('channel').setDescription('Salon d’annonce (défaut : salon événements configuré)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
  )
  .addSubcommand((s) => s.setName('list').setDescription('Événements à venir'))
  .addSubcommand((s) => s.setName('info').setDescription('Détails d’un événement').addStringOption((o) => o.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) => s.setName('register').setDescription('S’inscrire').addStringOption((o) => o.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) => s.setName('unregister').setDescription('Se désinscrire').addStringOption((o) => o.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) => s.setName('participants').setDescription('Liste des inscrits').addStringOption((o) => o.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) => s.setName('cancel').setDescription('Annuler un événement (organisateurs)').addStringOption((o) => o.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) =>
    s
      .setName('complete')
      .setDescription('Clôturer un événement et attribuer le badge de participation (organisateurs)')
      .addStringOption((o) => o.setName('event').setDescription('Événement').setRequired(true).setAutocomplete(true)),
  );

export function eventButtons(ev: GuildEvent) {
  const open = ev.status === 'scheduled';
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('ev', 'join', ev.id)).setLabel('S’inscrire').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(!open),
    new ButtonBuilder().setCustomId(cid('ev', 'leave', ev.id)).setLabel('Se désinscrire').setStyle(ButtonStyle.Secondary).setDisabled(!open),
    new ButtonBuilder().setCustomId(cid('ev', 'list', ev.id)).setLabel('Participants').setEmoji('👥').setStyle(ButtonStyle.Secondary),
  );
}

export async function buildEventEmbed(ctx: AppContext, ev: GuildEvent, withImage = true): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[] }> {
  const count = await registrationCount(ctx.db, ev.id);
  const status = ev.status === 'cancelled' ? '🚫 **Annulé**' : ev.status === 'completed' ? '🏁 **Terminé**' : `${discordTime(ev.startsAt, 'R')}`;
  const e = brandEmbed()
    .setTitle(`${EVENT_TYPE_LABELS[ev.type]} — ${ev.name}`)
    .setDescription(truncate(ev.description ?? '', 2000) || null)
    .addFields(
      field('📅 Début', discordTime(ev.startsAt, 'F')),
      field('⏱️ Fin', discordTime(ev.endsAt, 't')),
      field('👥 Inscrits', ev.capacity ? `${count}/${ev.capacity}` : String(count)),
      field('Statut', status),
    );
  const files: AttachmentBuilder[] = [];
  if (withImage) {
    const img = await getMedia(ctx.db, ev.guildId, ev.imageMediaId);
    if (img) {
      files.push(pngAttachment(img.data, 'event'));
      e.setImage('attachment://event.png');
    }
  }
  return { embeds: [e], files };
}

/** Refreshes the announcement message (counter, status). Best effort. */
async function refreshAnnouncement(ctx: AppContext, ev: GuildEvent): Promise<void> {
  if (!ev.channelId || !ev.messageId) return;
  try {
    const ch = await resolveTextChannel(ctx, ev.guildId, ev.channelId);
    const msg = await ch?.messages.fetch(ev.messageId);
    if (!msg) return;
    const view = await buildEventEmbed(ctx, ev, false);
    if (msg.embeds[0]?.image) view.embeds[0]!.setImage(msg.embeds[0].image.url);
    await msg.edit({ embeds: view.embeds, components: [eventButtons(ev)] });
  } catch (e) {
    ctx.logger.debug({ err: e }, 'event announcement refresh failed');
  }
}

/** Mirrors the event as a native Discord scheduled event when the bot is allowed to. */
async function createNativeEvent(ctx: AppContext, g: Guild, ev: GuildEvent, channelName: string | null): Promise<string | null> {
  try {
    const guild = await ctx.client.guilds.fetch(g.id);
    const me = guild.members.me ?? (await guild.members.fetchMe());
    if (!me.permissions.has(PermissionFlagsBits.ManageEvents) && !me.permissions.has(PermissionFlagsBits.CreateEvents)) return null;
    const img = await getMedia(ctx.db, g.id, ev.imageMediaId);
    const se = await guild.scheduledEvents.create({
      name: ev.name.slice(0, 100),
      description: truncate(`${EVENT_TYPE_LABELS[ev.type]}\n${ev.description ?? ''}\nInscription via Clutchify : /event register`, 1000),
      scheduledStartTime: ev.startsAt,
      scheduledEndTime: ev.endsAt,
      privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
      entityType: GuildScheduledEventEntityType.External,
      entityMetadata: { location: channelName ? `Discord · #${channelName}` : 'Discord' },
      image: img?.data,
      reason: 'Clutchify : création d’événement',
    });
    return se.id;
  } catch (e) {
    ctx.logger.warn({ err: e }, 'native scheduled event creation failed');
    return null;
  }
}

async function cancelNativeEvent(ctx: AppContext, ev: GuildEvent): Promise<void> {
  if (!ev.discordEventId) return;
  try {
    const guild = await ctx.client.guilds.fetch(ev.guildId);
    await guild.scheduledEvents.delete(ev.discordEventId);
  } catch (e) {
    ctx.logger.debug({ err: e }, 'native scheduled event deletion failed');
  }
}

async function participantsEmbed(ctx: AppContext, ev: GuildEvent) {
  const users = await listRegistrations(ctx.db, ev.id);
  return infoEmbed(`👥 Inscrits — ${ev.name} (${users.length}${ev.capacity ? `/${ev.capacity}` : ''})`, users.length ? truncate(users.map((u, n) => `${n + 1}. <@${u}>`).join('\n'), 4000) : '_Aucun inscrit pour le moment._');
}

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  const event = () => getEvent(ctx.db, actor.guildId, i.options.getString('event', true));
  switch (sub) {
    case 'create': {
      if (!isOrganizer(actor)) throw new UserError('Seuls les organisateurs peuvent créer des événements.');
      const startsAt = parseUserDate(i.options.getString('starts_at', true), guild.timezone);
      const image = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('image'), 'event_image', i.user.id);
      const ev = await createEvent(ctx.db, actor, {
        type: i.options.getString('type', true) as EventType,
        name: i.options.getString('name', true),
        startsAt,
        durationMinutes: i.options.getInteger('duration') ?? 120,
        capacity: i.options.getInteger('capacity'),
        description: i.options.getString('description'),
        reminderMinutes: i.options.getInteger('reminder') ?? 60,
        imageMediaId: image,
      });
      const channelId = i.options.getChannel('channel')?.id ?? guild.eventChannelId ?? i.channelId;
      const view = await buildEventEmbed(ctx, ev);
      const messageId = await postTo(ctx, guild.id, channelId, { ...view, components: [eventButtons(ev)] });
      const ch = messageId ? await resolveTextChannel(ctx, guild.id, channelId) : null;
      const discordEventId = await createNativeEvent(ctx, guild, ev, ch && 'name' in ch ? ch.name : null);
      await setEventDiscordRefs(ctx.db, ev.id, { channelId: messageId ? channelId : null, messageId, discordEventId });
      await reply(i, {
        embeds: [
          successEmbed(
            'Événement créé',
            `**${ev.name}** · ${discordTime(ev.startsAt, 'F')}\n${messageId ? `📣 Annonce publiée dans <#${channelId}>.` : '⚠️ Impossible de publier l’annonce (salon non configuré ou permissions manquantes).'}\n${discordEventId ? '📅 Événement Discord natif créé.' : 'ℹ️ Événement Discord natif non créé (permission « Gérer les événements » requise).'}${ev.reminderMinutes ? `\n⏰ Rappel ${ev.reminderMinutes} min avant.` : ''}`,
          ),
        ],
      });
      return;
    }
    case 'list': {
      const list = await listUpcomingEvents(ctx.db, actor.guildId);
      const lines = await Promise.all(list.map(async (e) => `• **${e.name}** · ${EVENT_TYPE_LABELS[e.type]} · ${discordTime(e.startsAt, 'f')} · ${await registrationCount(ctx.db, e.id)}${e.capacity ? `/${e.capacity}` : ''} inscrit(s)`));
      await reply(i, { embeds: [infoEmbed('📅 Événements à venir', lines.join('\n') || '_Aucun événement programmé._')] });
      return;
    }
    case 'info': {
      const ev = await event();
      await reply(i, { ...(await buildEventEmbed(ctx, ev)), components: [eventButtons(ev)] });
      return;
    }
    case 'register': {
      const res = await registerForEvent(ctx.db, actor, (await event()).id);
      await refreshAnnouncement(ctx, res.event);
      await reply(i, { embeds: [successEmbed('Inscription confirmée', `Tu participes à **${res.event.name}** (${discordTime(res.event.startsAt, 'F')}).`)] });
      return;
    }
    case 'unregister': {
      const res = await unregisterFromEvent(ctx.db, actor, (await event()).id);
      await refreshAnnouncement(ctx, res.event);
      await reply(i, { embeds: [successEmbed('Désinscription', `Tu ne participes plus à **${res.event.name}**.`)] });
      return;
    }
    case 'participants': {
      await reply(i, { embeds: [await participantsEmbed(ctx, await event())] });
      return;
    }
    case 'cancel': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const ev = await event();
      await reply(i, {
        embeds: [warningEmbed(`Annuler ${ev.name} ?`, 'Les inscrits seront prévenus dans le salon de l’événement. Action **irréversible**.')],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(cid('ev', 'cancel', ev.id)).setLabel('Annuler l’événement').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(cid('ev', 'abort')).setLabel('Retour').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    case 'complete': {
      const res = await completeEvent(ctx.db, actor, (await event()).id);
      await refreshAnnouncement(ctx, res.event);
      await reply(i, { embeds: [successEmbed('Événement clôturé', `**${res.event.name}** est terminé. Badge « Présent ! » attribué à ${res.awarded} joueur(s) ayant un profil.`)] });
      return;
    }
  }
}

export const eventCommand: SlashCommand = {
  data,
  defer: (i) => (['list', 'info', 'participants'].includes(i.options.getSubcommand()) ? 'public' : 'ephemeral'),
  execute,
};

export const eventComponents: ComponentHandler = {
  prefix: 'ev',
  async handle(ctx, i, action, args) {
    if (!i.isButton()) return;
    const { actor } = await actorFrom(ctx, i);
    switch (action) {
      case 'join': {
        const res = await registerForEvent(ctx.db, actor, args[0]!);
        await reply(i, { ephemeral: true, embeds: [successEmbed('Inscription confirmée', `Tu participes à **${res.event.name}** (${discordTime(res.event.startsAt, 'F')}).`)] });
        await refreshAnnouncement(ctx, res.event);
        return;
      }
      case 'leave': {
        const res = await unregisterFromEvent(ctx.db, actor, args[0]!);
        await reply(i, { ephemeral: true, embeds: [successEmbed('Désinscription', `Tu ne participes plus à **${res.event.name}**.`)] });
        await refreshAnnouncement(ctx, res.event);
        return;
      }
      case 'list': {
        await reply(i, { ephemeral: true, embeds: [await participantsEmbed(ctx, await getEvent(ctx.db, actor.guildId, args[0]!))] });
        return;
      }
      case 'cancel': {
        const res = await cancelEvent(ctx.db, actor, args[0]!);
        await i.update({ embeds: [successEmbed('Événement annulé', `**${res.event.name}** a été annulé.`)], components: [] });
        await refreshAnnouncement(ctx, res.event);
        await cancelNativeEvent(ctx, res.event);
        if (res.event.channelId && res.participants.length) {
          const mentions = res.participants.slice(0, 80);
          await postTo(ctx, res.event.guildId, res.event.channelId, {
            content: `🚫 **${res.event.name}** est annulé. ${mentions.map((u) => `<@${u}>`).join(' ')}`,
            allowedMentions: { users: mentions },
          });
        }
        return;
      }
      case 'abort': {
        await i.update({ embeds: [infoEmbed('Action annulée')], components: [] });
        return;
      }
    }
  },
};
