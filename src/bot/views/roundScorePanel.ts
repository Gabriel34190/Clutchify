/**
 * File: roundScorePanel.ts
 * Description: Round-by-round score reporting: click the winner of each round instead of typing a score.
 * Responsibilities:
 * - Build the private picker of a match (rounds already picked, running score, controls).
 * - List the matches the user can report (button on the tournament card).
 * - Handle its components (prefix `rs`) and submit the final score through reportResult.
 * The picks travel in the custom ids ("121"), so the picker keeps no state and survives restarts.
 * Interactions: roundScore.ts (score maths), reportResult / canReportMatch (rules), matchReport.ts (outcome).
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type EmbedBuilder } from 'discord.js';
import type { Match, Team } from '../../db/schema.js';
import { UserError } from '../../lib/errors.js';
import type { Actor } from '../../services/permissions.js';
import { encodeRoundPicks, parseRoundPicks, scoreFromRounds, type RoundWinner } from '../../services/roundScore.js';
import { canReportMatch, getMatch, listMatches, reportResult, requireTournament, teamNames } from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { replyPrivate } from '../respond.js';
import { customId, type ComponentHandler } from '../types.js';
import { brandEmbed } from '../ui/embeds.js';
import { sendReportOutcome } from './matchReport.js';

const PREFIX = 'rs';

export interface RoundPickerMessage {
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

function teamName(names: Map<string, Team>, teamId: string | null): string {
  return (teamId && names.get(teamId)?.name) || 'Équipe inconnue';
}

/** Picker view for a match, given the rounds picked so far. */
export function buildRoundPicker(match: Match, names: Map<string, Team>, picks: RoundWinner[]): RoundPickerMessage {
  const score = scoreFromRounds(match.bestOf, picks);
  const name1 = teamName(names, match.team1Id);
  const name2 = teamName(names, match.team2Id);
  const lines = picks.map((pick, index) => `Manche ${index + 1} : ✅ **${pick === 1 ? name1 : name2}**`);
  lines.push('', `Score : **${name1} ${score.score1} – ${score.score2} ${name2}**`);
  if (score.winner) lines.push('', `🏆 **${score.winner === 1 ? name1 : name2}** gagne. Valide pour envoyer le score.`);
  else lines.push('', `Qui a gagné la **manche ${picks.length + 1}** ?`);
  const embed = brandEmbed().setTitle(`🎮 Match #${match.number} — ${name1} vs ${name2} (Bo${match.bestOf})`).setDescription(lines.join('\n'));

  const code = encodeRoundPicks(picks);
  const undo = new ButtonBuilder()
    .setCustomId(customId(PREFIX, 'p', match.id, code.slice(0, -1)))
    .setLabel('Annuler la dernière manche')
    .setEmoji('↩️')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(picks.length === 0);
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (score.winner) {
    row.addComponents(
      new ButtonBuilder().setCustomId(customId(PREFIX, 'ok', match.id, code)).setLabel(`Valider ${score.score1} – ${score.score2}`).setEmoji('✅').setStyle(ButtonStyle.Success),
      undo,
    );
    // With a single pick, "undo" already resets: avoid two buttons with the same id.
    if (picks.length > 1) row.addComponents(new ButtonBuilder().setCustomId(customId(PREFIX, 'p', match.id, '')).setLabel('Recommencer').setEmoji('🔄').setStyle(ButtonStyle.Secondary));
  } else {
    row.addComponents(
      new ButtonBuilder().setCustomId(customId(PREFIX, 'p', match.id, `${code}1`)).setLabel(name1.slice(0, 80)).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(customId(PREFIX, 'p', match.id, `${code}2`)).setLabel(name2.slice(0, 80)).setStyle(ButtonStyle.Primary),
      undo,
    );
  }
  return { content: '', embeds: [embed], components: [row] };
}

function assertReportable(match: Match): void {
  if (match.status === 'completed') throw new UserError('Ce match est déjà validé. Un organisateur peut corriger le score avec `/match correct`.');
  if (match.status !== 'ready' && match.status !== 'reported') throw new UserError('Ce match ne peut pas encore être joué (adversaire inconnu).');
}

/** Opens the picker of a match after checking the user may report it. */
export async function openRoundPicker(context: AppContext, actor: Actor, match: Match): Promise<RoundPickerMessage> {
  assertReportable(match);
  if (!(await canReportMatch(context.db, actor, match))) throw new UserError('Seuls les capitaines/managers des deux équipes ou un organisateur peuvent déclarer ce score.');
  return buildRoundPicker(match, await teamNames(context.db, [match.team1Id, match.team2Id]), []);
}

/** Matches of a tournament waiting for a score that this user may report. */
async function reportableMatches(context: AppContext, actor: Actor, tournamentId: string): Promise<Match[]> {
  const open = (await listMatches(context.db, tournamentId)).filter((match) => match.status === 'ready' || match.status === 'reported');
  const allowed: Match[] = [];
  for (const match of open) if (await canReportMatch(context.db, actor, match)) allowed.push(match);
  return allowed;
}

/** Components of the picker. `list` comes from the "Déclarer un score" button of the tournament card. */
export const roundScoreComponents: ComponentHandler = {
  prefix: PREFIX,
  async handle(context, interaction, action, args) {
    if (interaction.isModalSubmit()) return;
    const { actor, guild } = await actorFrom(context, interaction);

    if (action === 'list' && interaction.isButton()) {
      const matches = await reportableMatches(context, actor, args[0]!);
      if (matches.length === 0) throw new UserError('Aucun match à déclarer pour toi dans ce tournoi (capitaine, manager ou organisateur requis).');
      if (matches.length === 1) {
        await replyPrivate(interaction, buildRoundPicker(matches[0]!, await teamNames(context.db, [matches[0]!.team1Id, matches[0]!.team2Id]), []));
        return;
      }
      const names = await teamNames(context.db, matches.flatMap((match) => [match.team1Id, match.team2Id]));
      const menu = new StringSelectMenuBuilder()
        .setCustomId(customId(PREFIX, 'pick'))
        .setPlaceholder('Choisis le match')
        .addOptions(matches.slice(0, 25).map((match) => ({ label: `#${match.number} · ${teamName(names, match.team1Id)} vs ${teamName(names, match.team2Id)}`.slice(0, 100), value: match.id })));
      await replyPrivate(interaction, { content: 'Quel match déclarer ?', components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] });
      return;
    }

    if (action === 'pick' && interaction.isStringSelectMenu()) {
      const match = await getMatch(context.db, actor.guildId, interaction.values[0]!);
      await interaction.update(await openRoundPicker(context, actor, match));
      return;
    }

    if (!interaction.isButton()) return;
    const match = await getMatch(context.db, actor.guildId, args[0]!);
    const picks = parseRoundPicks(args[1]);

    if (action === 'p') {
      assertReportable(match);
      await interaction.update(buildRoundPicker(match, await teamNames(context.db, [match.team1Id, match.team2Id]), picks));
      return;
    }

    if (action === 'ok') {
      const score = scoreFromRounds(match.bestOf, picks);
      if (!score.winner) throw new UserError('Le match n’est pas terminé : choisis le vainqueur des manches restantes.');
      if (!match.tournamentId) throw new UserError('Ce match ne fait pas partie d’un tournoi.');
      await interaction.deferUpdate();
      const result = await reportResult(context.db, actor, match.id, score.score1, score.score2);
      const tournament = await requireTournament(context.db, actor.guildId, match.tournamentId);
      await sendReportOutcome(context, interaction, guild, tournament, match, result);
    }
  },
};
