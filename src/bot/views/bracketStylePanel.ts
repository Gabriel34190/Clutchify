/**
 * File: bracketStylePanel.ts
 * Description: Interactive panel to pick the bracket look from Discord (no options to type).
 * Responsibilities:
 * - Build the panel: theme select menu, neon toggle, custom colour, background removal, live preview,
 *   plus "register teams" (during registration) and "done" (closes the panel).
 * - Handle its components (prefix `bs`): every click saves the style and redraws the preview.
 * Interactions: updateBracketStyle (service), buildBracketPreview (image), tournamentChanged (public card refresh).
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type AttachmentBuilder,
  type EmbedBuilder,
} from 'discord.js';
import { BRACKET_THEMES, bracketTheme } from '../../cards/bracketThemes.js';
import type { Tournament } from '../../db/schema.js';
import { PermissionError } from '../../lib/errors.js';
import { colorToHex, parseColor } from '../../lib/validation.js';
import { isOrganizer } from '../../services/permissions.js';
import { requireTournament, updateBracketStyle, type BracketStyleInput } from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { tournamentChanged } from '../tournamentSync.js';
import { customId, type ComponentHandler } from '../types.js';
import { brandEmbed } from '../ui/embeds.js';
import { buildBracketPreview } from './tournamentView.js';

const PREFIX = 'bs';

/** Colour swatch shown next to each theme in the select menu. */
const THEME_EMOJIS: Record<string, string> = {
  violet: '🟣',
  cyan: '💠',
  gold: '🟡',
  red: '🔴',
  green: '🟢',
  pink: '🌸',
  blue: '🔵',
  white: '⚪',
};

export interface StylePanelMessage {
  embeds: EmbedBuilder[];
  files: AttachmentBuilder[];
  components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[];
}

/** Builds the style panel of a tournament: current settings, preview image and controls. */
export async function buildStylePanel(context: AppContext, tournament: Tournament): Promise<StylePanelMessage> {
  const theme = bracketTheme(tournament.bracketTheme);
  const customColor = tournament.bracketColor !== null;
  const lines = [
    `Thème : **${theme.label}**${customColor ? ` · couleur perso \`${colorToHex(tournament.bracketColor)}\`` : ''}`,
    `Néon : **${tournament.bracketNeon ? 'activé' : 'désactivé'}** · Fond : **${tournament.bracketBgMediaId ? 'image perso' : 'dégradé du thème'}**`,
    '',
    'Choisis un thème dans le menu, ou une couleur perso. L’aperçu se met à jour à chaque choix.',
    'Image de fond ou logo : `/tournament style background:` / `logo:`.',
  ];
  const preview = await buildBracketPreview(context, tournament);
  const embed = brandEmbed(tournament.bracketColor ?? parseColor(theme.accent)).setTitle(`🎨 Style du bracket — ${tournament.name}`).setDescription(lines.join('\n'));
  if (preview) embed.setImage('attachment://bracket.png');
  else embed.setFooter({ text: 'Ce format se joue en classement : le style s’applique aux playoffs éventuels.' });

  const themeMenu = new StringSelectMenuBuilder()
    .setCustomId(customId(PREFIX, 'theme', tournament.id))
    .setPlaceholder('Choisis un thème de couleur')
    .addOptions(
      BRACKET_THEMES.map((option) => ({
        label: option.label,
        value: option.id,
        description: `Couleur ${option.accent}`,
        emoji: THEME_EMOJIS[option.id],
        default: option.id === theme.id && !customColor,
      })),
    );
  const buttons = [
    new ButtonBuilder()
      .setCustomId(customId(PREFIX, 'neon', tournament.id))
      .setLabel(tournament.bracketNeon ? 'Néon : activé' : 'Néon : désactivé')
      .setEmoji('✨')
      .setStyle(tournament.bracketNeon ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(customId(PREFIX, 'color', tournament.id)).setLabel('Couleur perso').setEmoji('🎨').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(customId(PREFIX, 'reset', tournament.id)).setLabel('Couleur du thème').setEmoji('↩️').setStyle(ButtonStyle.Secondary).setDisabled(!customColor),
    new ButtonBuilder().setCustomId(customId(PREFIX, 'nobg', tournament.id)).setLabel('Retirer le fond').setEmoji('🖼️').setStyle(ButtonStyle.Danger).setDisabled(!tournament.bracketBgMediaId),
  ];
  // The panel sits right under the tournament card and can push it off screen: offer the next
  // step (registering teams) here too, and a way to close the panel.
  const nextSteps = new ActionRowBuilder<ButtonBuilder>();
  if (tournament.status === 'registration') {
    nextSteps.addComponents(new ButtonBuilder().setCustomId(customId('tn', 'reg', tournament.id)).setLabel('Inscrire des équipes').setEmoji('✍️').setStyle(ButtonStyle.Success));
  }
  nextSteps.addComponents(new ButtonBuilder().setCustomId(customId(PREFIX, 'done', tournament.id)).setLabel('Terminé').setEmoji('✅').setStyle(ButtonStyle.Secondary));
  return {
    embeds: [embed],
    files: preview ? [preview] : [],
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(themeMenu), new ActionRowBuilder<ButtonBuilder>().addComponents(buttons), nextSteps],
  };
}

function colorModal(tournament: Tournament): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId('color')
    .setLabel('Code couleur (ex. #ff2d95)')
    .setStyle(TextInputStyle.Short)
    .setMinLength(3)
    .setMaxLength(7)
    .setRequired(true);
  if (tournament.bracketColor !== null) input.setValue(colorToHex(tournament.bracketColor));
  return new ModalBuilder()
    .setCustomId(customId(PREFIX, 'colorset', tournament.id))
    .setTitle('Couleur perso du bracket')
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

/** Components of the style panel. Organizers only; each change redraws the panel in place. */
export const bracketStyleComponents: ComponentHandler = {
  prefix: PREFIX,
  async handle(context, interaction, action, args) {
    const { actor } = await actorFrom(context, interaction);
    if (!isOrganizer(actor)) throw new PermissionError('Seuls les organisateurs personnalisent le bracket.');
    const tournament = await requireTournament(context.db, actor.guildId, args[0]!);

    // Close the panel: the style is already saved at every click.
    if (action === 'done' && interaction.isButton()) {
      await interaction.deferUpdate();
      await interaction.deleteReply().catch(() => interaction.editReply({ content: '✅ Style enregistré.', embeds: [], components: [], attachments: [] }));
      return;
    }

    // Opening the colour modal must be the first response: no defer before it.
    if (action === 'color') {
      if (interaction.isButton()) await interaction.showModal(colorModal(tournament));
      return;
    }

    let change: BracketStyleInput | null = null;
    if (action === 'theme' && interaction.isStringSelectMenu()) change = { theme: interaction.values[0] };
    else if (action === 'neon' && interaction.isButton()) change = { neon: !tournament.bracketNeon };
    else if (action === 'reset' && interaction.isButton()) change = { color: null };
    else if (action === 'nobg' && interaction.isButton()) change = { backgroundMediaId: null };
    else if (action === 'colorset' && interaction.isModalSubmit()) change = { color: parseColor(interaction.fields.getTextInputValue('color'), 'Couleur') };
    if (!change) return;

    // A modal opened from the panel can update the panel message itself.
    if (interaction.isModalSubmit()) {
      if (!interaction.isFromMessage()) return;
      await interaction.deferUpdate();
    } else {
      await interaction.deferUpdate();
    }
    const updated = await updateBracketStyle(context.db, actor, tournament.id, change);
    await interaction.editReply({ ...(await buildStylePanel(context, updated)), attachments: [] });
    await tournamentChanged(context, actor.guildId, updated.id);
  },
};
