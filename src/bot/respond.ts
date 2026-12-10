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
export async function reply(interaction: RepliableInteraction, payload: ReplyPayload): Promise<void> {
  const { ephemeral, ...rest } = payload;
  if (interaction.deferred && !interaction.replied) {
    await interaction.editReply(rest as InteractionEditReplyOptions);
  } else if (interaction.replied) {
    await interaction.followUp({ ...rest, flags: ephemeral ? MessageFlags.Ephemeral : undefined });
  } else {
    await interaction.reply({ ...rest, flags: ephemeral ? MessageFlags.Ephemeral : undefined });
  }
}

/** Always private, even if the interaction was deferred publicly. */
export async function replyPrivate(interaction: RepliableInteraction, payload: Omit<ReplyPayload, 'ephemeral'>): Promise<void> {
  if (interaction.deferred && !interaction.replied) {
    const ephemeralDefer = interaction.ephemeral === true;
    if (ephemeralDefer) {
      await interaction.editReply(payload as InteractionEditReplyOptions);
      return;
    }
    // Public deferReply: drop the "thinking…" placeholder. After a component deferUpdate
    // (ephemeral is null) the "reply" is the message holding the buttons: keep it.
    if (interaction.ephemeral === false) await interaction.deleteReply().catch(() => undefined);
    await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    return;
  }
  if (interaction.replied) {
    await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}
