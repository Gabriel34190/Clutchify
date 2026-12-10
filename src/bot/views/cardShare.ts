import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { getPlayerById } from '../../services/players.js';
import { requireTeam } from '../../services/teams.js';
import { NotFoundError } from '../../lib/errors.js';
import { actorFrom } from '../actor.js';
import { renderLimiter } from '../rateLimit.js';
import { cid, type ComponentHandler } from '../types.js';
import { errorEmbed, pngAttachment } from '../ui/embeds.js';
import { renderPlayerCardFor } from './playerView.js';
import { renderTeamCardFor } from './teamView.js';

/** "Publish in channel" button under a privately generated card. */
export function cardShareRow(kind: 'p' | 't', id: string, template: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('card', 'share', kind, id, template)).setLabel('Publier dans le salon').setEmoji('📣').setStyle(ButtonStyle.Primary),
  );
}

export const cardComponents: ComponentHandler = {
  prefix: 'card',
  async handle(ctx, i, action, args) {
    if (action !== 'share' || !i.isButton()) return;
    const wait = renderLimiter.take(i.user.id);
    if (wait > 0) {
      await i.reply({ embeds: [errorEmbed(`Réessaie dans ${Math.ceil(wait / 1000)} s.`, 'Trop de cartes générées')], flags: MessageFlags.Ephemeral });
      return;
    }
    const { actor } = await actorFrom(ctx, i);
    const [kind, id, template] = args;
    await i.deferReply();
    if (kind === 'p') {
      const player = await getPlayerById(ctx.db, actor.guildId, id!);
      if (!player) throw new NotFoundError('Ce profil n’existe plus.');
      const user = await ctx.client.users.fetch(player.userId).catch(() => null);
      const png = await renderPlayerCardFor(ctx, player, user, template!);
      await i.editReply({ content: `🃏 Player Card de **${player.competitiveName}**, partagée par <@${i.user.id}>`, files: [pngAttachment(png, `card-${player.competitiveName}-${template}`)], allowedMentions: { parse: [] } });
    } else {
      const team = await requireTeam(ctx.db, actor.guildId, id!);
      const png = await renderTeamCardFor(ctx, team, template!);
      await i.editReply({ content: `🃏 Team Card **${team.name}**, partagée par <@${i.user.id}>`, files: [pngAttachment(png, `team-${team.name}-${template}`)], allowedMentions: { parse: [] } });
    }
  },
};
