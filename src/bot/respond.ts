import {
  MessageFlags,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  type RepliableInteraction,
} from 'discord.js';

export type ReplyPayload = Omit<InteractionReplyOptions, 'flags'> & { ephemeral?: boolean };

/**
 * Sends a response whatever the interaction state (fresh, deferred, already replied).
 * Ephemerality is honoured when possible; a deferred reply keeps the mode chosen at defer time.
 */
export async function reply(i: RepliableInteraction, payload: ReplyPayload): Promise<void> {
  const { ephemeral, ...rest } = payload;
  if (i.deferred && !i.replied) {
    await i.editReply(rest as InteractionEditReplyOptions);
  } else if (i.replied) {
    await i.followUp({ ...rest, flags: ephemeral ? MessageFlags.Ephemeral : undefined });
  } else {
    await i.reply({ ...rest, flags: ephemeral ? MessageFlags.Ephemeral : undefined });
  }
}

/** Always private, even if the interaction was deferred publicly. */
export async function replyPrivate(i: RepliableInteraction, payload: Omit<ReplyPayload, 'ephemeral'>): Promise<void> {
  if (i.deferred && !i.replied) {
    const ephemeralDefer = i.ephemeral === true;
    if (ephemeralDefer) {
      await i.editReply(payload as InteractionEditReplyOptions);
      return;
    }
    // Public deferReply: drop the "thinking…" placeholder. After a component deferUpdate
    // (ephemeral is null) the "reply" is the message holding the buttons: keep it.
    if (i.ephemeral === false) await i.deleteReply().catch(() => undefined);
    await i.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    return;
  }
  if (i.replied) {
    await i.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    return;
  }
  await i.reply({ ...payload, flags: MessageFlags.Ephemeral });
}
