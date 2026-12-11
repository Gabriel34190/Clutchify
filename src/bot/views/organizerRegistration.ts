/**
 * File: organizerRegistration.ts
 * Description: Lets organizers register any team, without its captain, from the tournament card.
 * Responsibilities:
 * - List the teams that can still join (same game, not already registered), several at once.
 * - Search by name when more than 25 teams are eligible (Discord select menu limit).
 * - Handle its components (prefix `or`): register the picked teams, then auto-start if full.
 * Permissions: organizers only (same rule as registerTeam, which auto-approves their entries).
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type EmbedBuilder,
} from 'discord.js';
import type { Team, Tournament } from '../../db/schema.js';
import { isAppError, PermissionError, UserError } from '../../lib/errors.js';
import { isOrganizer } from '../../services/permissions.js';
import { listTeams, requireTeam } from '../../services/teams.js';
import { listEntries, registerTeam, requireTournament } from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { autoStartIfFull } from '../tournamentStart.js';
import { tournamentChanged } from '../tournamentSync.js';
import { customId, type ComponentHandler } from '../types.js';
import { successEmbed, warningEmbed } from '../ui/embeds.js';

const PREFIX = 'or';
const MAX_OPTIONS = 25;

export interface OrganizerRegistrationMessage {
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[];
}

/** Teams of the tournament's game that are not registered yet, and the free slots left. */
async function eligibleTeams(context: AppContext, tournament: Tournament): Promise<{ teams: Team[]; freeSlots: number }> {
  const active = await listEntries(context.db, tournament.id, ['pending', 'approved']);
  const taken = new Set(active.map((entry) => entry.teamId));
  const teams = (await listTeams(context.db, tournament.guildId, tournament.game)).filter((team) => !taken.has(team.id));
  return { teams, freeSlots: Math.max(0, tournament.maxTeams - active.length) };
}

/** Multi-select of eligible teams, optionally filtered by a name search. */
export async function buildOrganizerRegistration(context: AppContext, tournament: Tournament, search?: string): Promise<OrganizerRegistrationMessage> {
  const { teams, freeSlots } = await eligibleTeams(context, tournament);
  if (freeSlots === 0) throw new UserError('Le tournoi est complet.');
  if (teams.length === 0) throw new UserError(`Aucune équipe ${tournament.game} à inscrire : elles sont toutes déjà inscrites, ou il faut d’abord en créer.`);
  const query = search?.trim().toLowerCase();
  const matching = query ? teams.filter((team) => team.name.toLowerCase().includes(query) || team.tag?.toLowerCase().includes(query)) : teams;
  if (matching.length === 0) throw new UserError(`Aucune équipe ne correspond à « ${search} ».`);
  const shown = matching.slice(0, MAX_OPTIONS);

  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId(PREFIX, 'sel', tournament.id))
    .setPlaceholder('Choisis les équipes à inscrire')
    .setMinValues(1)
    .setMaxValues(Math.min(shown.length, freeSlots))
    .addOptions(shown.map((team) => ({ label: team.name.slice(0, 100), value: team.id, description: team.tag ? `[${team.tag}]` : undefined })));
  const rows: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)];
  if (teams.length > MAX_OPTIONS || query) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(customId(PREFIX, 'find', tournament.id)).setLabel('Rechercher une équipe').setEmoji('🔎').setStyle(ButtonStyle.Secondary)));
  }
  const hidden = matching.length - shown.length;
  const lines = [
    `🛡️ **Inscrire des équipes à ${tournament.name}** (sans passer par le capitaine).`,
    `Places restantes : **${freeSlots}**. Les inscriptions faites par un organisateur sont validées directement.`,
  ];
  if (query) lines.push(`Recherche : « ${search} » — ${matching.length} équipe(s).`);
  if (hidden > 0) lines.push(`_${hidden} autre(s) équipe(s) non affichée(s) : utilise la recherche._`);
  return { content: lines.join('\n'), embeds: [], components: rows };
}

function searchModal(tournamentId: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId(PREFIX, 'q', tournamentId))
    .setTitle('Rechercher une équipe')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId('query').setLabel('Nom ou tag (une partie suffit)').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(50),
      ),
    );
}

export const organizerRegistrationComponents: ComponentHandler = {
  prefix: PREFIX,
  async handle(context, interaction, action, args) {
    const { actor, guild } = await actorFrom(context, interaction);
    if (!isOrganizer(actor)) throw new PermissionError('Seuls les organisateurs inscrivent des équipes sans leur capitaine.');
    const tournament = await requireTournament(context.db, actor.guildId, args[0]!);

    if (action === 'find' && interaction.isButton()) {
      await interaction.showModal(searchModal(tournament.id));
      return;
    }

    if (action === 'q' && interaction.isModalSubmit() && interaction.isFromMessage()) {
      await interaction.update(await buildOrganizerRegistration(context, tournament, interaction.fields.getTextInputValue('query')));
      return;
    }

    if (action === 'sel' && interaction.isStringSelectMenu()) {
      await interaction.deferUpdate();
      const registered: string[] = [];
      const errors: string[] = [];
      for (const teamId of interaction.values) {
        const team = await requireTeam(context.db, actor.guildId, teamId).catch(() => null);
        try {
          await registerTeam(context.db, actor, tournament.id, teamId);
          registered.push(team?.name ?? 'Équipe');
        } catch (error) {
          if (!isAppError(error)) throw error;
          errors.push(`**${team?.name ?? 'Équipe'}** : ${error.message}`);
        }
      }
      const embeds = [];
      if (registered.length) embeds.push(successEmbed('Équipe(s) inscrite(s)', `${registered.map((name) => `✅ **${name}**`).join('\n')}\n→ **${tournament.name}** (par <@${interaction.user.id}>)`));
      if (errors.length) embeds.push(warningEmbed('Non inscrite(s)', errors.join('\n').slice(0, 4000)));
      await interaction.editReply({ content: '', embeds, components: [] });
      if (registered.length) {
        await tournamentChanged(context, actor.guildId, tournament.id);
        await autoStartIfFull(context, guild, tournament.id);
      }
    }
  },
};
