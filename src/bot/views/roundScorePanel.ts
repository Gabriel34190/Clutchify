/**
 * File: roundScorePanel.ts
 * Description: Round-by-round score reporting: click the winner of each round instead of typing a score.
 * Responsibilities:
 * - Build the private picker of a match (rounds already picked, running score, controls).
 * - Points mode (tournament with points per round): +1 / -1 per team, round won at N points or by hand.
 * - List the matches the user can report (button on the tournament card).
 * - Handle its components (prefix `rs`) and submit the final score through reportResult.
 * The picks travel in the custom ids ("121"), so the picker keeps no state and survives restarts.
 * Interactions: roundScore.ts (score maths), reportResult / canReportMatch (rules), matchReport.ts (outcome).
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, type EmbedBuilder } from 'discord.js';
import type { Match, Team } from '../../db/schema.js';
import { UserError } from '../../lib/errors.js';
import type { Actor } from '../../services/permissions.js';
import {
  addPoint,
  awardRound,
  encodePointsState,
  encodeRoundPicks,
  MAX_ROUND_POINTS,
  parsePointsState,
  parseRoundPicks,
  scoreFromPointsState,
  scoreFromRounds,
  undoRound,
  type PointsState,
  type RoundWinner,
} from '../../services/roundScore.js';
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

/**
 * Points mode picker: +1 / -1 per team in the current round, automatic round win at `target`
 * points, and "wins the round" buttons usable at any time (e.g. when time runs out).
 * Every button carries the next state in its id; a trailing tag keeps ids unique.
 */
export function buildPointsPicker(match: Match, names: Map<string, Team>, state: PointsState, target: number): RoundPickerMessage {
  const score = scoreFromPointsState(match.bestOf, state);
  const name1 = teamName(names, match.team1Id);
  const name2 = teamName(names, match.team2Id);
  const lines = state.rounds.map((round, index) => `Manche ${index + 1} : ✅ **${round.winner === 1 ? name1 : name2}** · ${round.points1} – ${round.points2}`);
  lines.push('', `Manches : **${name1} ${score.score1} – ${score.score2} ${name2}**`);
  if (score.winner) {
    lines.push('', `🏆 **${score.winner === 1 ? name1 : name2}** gagne. Valide pour envoyer le score.`);
  } else {
    lines.push('', `**Manche ${state.rounds.length + 1}** (en ${target} points) : **${name1} ${state.current[0]} – ${state.current[1]} ${name2}**`);
    lines.push('_Ajoute les points ; la manche se termine toute seule à ' + `${target} points, ou donne-la à une équipe à tout moment._`);
  }
  const embed = brandEmbed().setTitle(`🎮 Match #${match.number} — ${name1} vs ${name2} (Bo${match.bestOf})`).setDescription(lines.join('\n'));
  const stateButton = (next: PointsState, tag: string) => new ButtonBuilder().setCustomId(customId(PREFIX, 's', match.id, encodePointsState(next), tag));
  const undo = stateButton(undoRound(state), 'u')
    .setLabel(state.rounds.length ? 'Annuler la dernière manche' : 'Remettre à 0')
    .setEmoji('↩️')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(state.rounds.length === 0 && state.current[0] === 0 && state.current[1] === 0);

  if (score.winner) {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(customId(PREFIX, 'ok', match.id, encodePointsState(state))).setLabel(`Valider ${score.score1} – ${score.score2}`).setEmoji('✅').setStyle(ButtonStyle.Success),
      undo,
      stateButton({ rounds: [], current: [0, 0] }, 'r').setLabel('Recommencer').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    );
    return { content: '', embeds: [embed], components: [row] };
  }
  const short = (name: string) => name.slice(0, 60);
  const points = new ActionRowBuilder<ButtonBuilder>().addComponents(
    stateButton(addPoint(state, 1, 1, target), 'p1').setLabel(`+1 ${short(name1)}`).setStyle(ButtonStyle.Primary),
    stateButton(addPoint(state, 1, -1, target), 'm1').setLabel('-1').setStyle(ButtonStyle.Secondary).setDisabled(state.current[0] === 0),
    stateButton(addPoint(state, 2, 1, target), 'p2').setLabel(`+1 ${short(name2)}`).setStyle(ButtonStyle.Primary),
    stateButton(addPoint(state, 2, -1, target), 'm2').setLabel('-1').setStyle(ButtonStyle.Secondary).setDisabled(state.current[1] === 0),
  );
  const rounds = new ActionRowBuilder<ButtonBuilder>().addComponents(
    stateButton(awardRound(state, 1), 'w1').setLabel(`${short(name1)} gagne la manche`).setEmoji('🏆').setStyle(ButtonStyle.Success),
    stateButton(awardRound(state, 2), 'w2').setLabel(`${short(name2)} gagne la manche`).setEmoji('🏆').setStyle(ButtonStyle.Success),
    undo,
  );
  return { content: '', embeds: [embed], components: [points, rounds] };
}

async function roundPointsOf(context: AppContext, match: Match): Promise<number | null> {
  if (!match.tournamentId) return null;
  return (await requireTournament(context.db, match.guildId, match.tournamentId)).roundPoints;
}

/** Empty picker of a match: points mode when the tournament sets points per round, clicks otherwise. */
async function initialPicker(context: AppContext, match: Match): Promise<RoundPickerMessage> {
  const names = await teamNames(context.db, [match.team1Id, match.team2Id]);
  const target = await roundPointsOf(context, match);
  return target ? buildPointsPicker(match, names, { rounds: [], current: [0, 0] }, target) : buildRoundPicker(match, names, []);
}

function assertReportable(match: Match): void {
  if (match.status === 'completed') throw new UserError('Ce match est déjà validé. Un organisateur peut corriger le score avec `/match correct`.');
  if (match.status !== 'ready' && match.status !== 'reported') throw new UserError('Ce match ne peut pas encore être joué (adversaire inconnu).');
}

/** Opens the picker of a match after checking the user may report it. */
export async function openRoundPicker(context: AppContext, actor: Actor, match: Match): Promise<RoundPickerMessage> {
  assertReportable(match);
  if (!(await canReportMatch(context.db, actor, match))) throw new UserError('Seuls les capitaines/managers des deux équipes ou un organisateur peuvent déclarer ce score.');
  return initialPicker(context, match);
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
        await replyPrivate(interaction, await initialPicker(context, matches[0]!));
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
    const code = args[1];

    if (action === 'p') {
      assertReportable(match);
      await interaction.update(buildRoundPicker(match, await teamNames(context.db, [match.team1Id, match.team2Id]), parseRoundPicks(code)));
      return;
    }

    if (action === 's') {
      assertReportable(match);
      const target = (await roundPointsOf(context, match)) ?? MAX_ROUND_POINTS;
      await interaction.update(buildPointsPicker(match, await teamNames(context.db, [match.team1Id, match.team2Id]), parsePointsState(code), target));
      return;
    }

    if (action === 'ok') {
      // Points mode codes contain "_" (rounds + current points); click mode codes look like "121".
      const pointsState = code?.includes('_') ? parsePointsState(code) : null;
      const score = pointsState ? scoreFromPointsState(match.bestOf, pointsState) : scoreFromRounds(match.bestOf, parseRoundPicks(code));
      if (!score.winner) throw new UserError('Le match n’est pas terminé : choisis le vainqueur des manches restantes.');
      if (!match.tournamentId) throw new UserError('Ce match ne fait pas partie d’un tournoi.');
      await interaction.deferUpdate();
      const result = await reportResult(context.db, actor, match.id, score.score1, score.score2, pointsState?.rounds);
      const tournament = await requireTournament(context.db, actor.guildId, match.tournamentId);
      await sendReportOutcome(context, interaction, guild, tournament, match, result);
    }
  },
};
