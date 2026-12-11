/**
 * File: matchReport.ts
 * Description: Discord responses after a score is declared, shared by every way of reporting.
 * Responsibilities:
 * - Confirm / contest buttons for the opposing captain.
 * - Answer a reportResult outcome: validated (announce progress), reported (ask the opponent
 *   to confirm) or disputed (warn and log for organizers).
 * Interactions: /tournament result (typed score) and the round picker (roundScorePanel.ts).
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type RepliableInteraction } from 'discord.js';
import type { Guild, Match, Tournament } from '../../db/schema.js';
import { requireTournament, teamNames, type reportResult } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { logToGuild } from '../discord.js';
import { reply } from '../respond.js';
import { customId } from '../types.js';
import { brandEmbed, matchLine, successEmbed, warningEmbed } from '../ui/embeds.js';
import { announceProgress } from './tournamentView.js';

export type ReportOutcome = Awaited<ReturnType<typeof reportResult>>;

export function reportButtons(match: Match) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('mt', 'ok', match.id)).setLabel('Confirmer le score').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(customId('mt', 'no', match.id)).setLabel('Contester').setEmoji('⚠️').setStyle(ButtonStyle.Danger),
  );
}

/** Replies to the reporter, then notifies the opponent, the channel or the organizers as needed. */
export async function sendReportOutcome(context: AppContext, interaction: RepliableInteraction, guildSettings: Guild, tournament: Tournament, match: Match, result: ReportOutcome): Promise<void> {
  const names = await teamNames(context.db, [match.team1Id, match.team2Id]);
  if (result.status === 'validated') {
    await reply(interaction, { content: '', embeds: [successEmbed('Résultat validé', matchLine(result.progress.match, names))], components: [] });
    await announceProgress(context, guildSettings, await requireTournament(context.db, guildSettings.id, tournament.id), result.progress);
  } else if (result.status === 'reported') {
    const opponentTeam = result.match.reportedByTeamId === match.team1Id ? match.team2Id : match.team1Id;
    await reply(interaction, { content: '', embeds: [successEmbed('Score déclaré', `${matchLine(result.match, names)}\nL’équipe adverse doit confirmer.`)], components: [] });
    await interaction.followUp({
      content: `📝 Score déclaré par <@${interaction.user.id}> pour **${tournament.name}**. Capitaine de **${names.get(opponentTeam!)?.name ?? 'l’adversaire'}**, confirme ou conteste :`,
      embeds: [brandEmbed().setDescription(matchLine(result.match, names))],
      components: [reportButtons(result.match)],
    });
  } else {
    await reply(interaction, { content: '', embeds: [warningEmbed('Scores contradictoires', `Ton score ne correspond pas à celui déclaré par l’adversaire (${result.match.reportedScore1} – ${result.match.reportedScore2}). Un organisateur doit trancher avec \`/tournament result\`.`)], components: [] });
    await logToGuild(context, guildSettings, { embeds: [warningEmbed('Litige de score', `Match #${match.number} de **${tournament.name}** : déclarations contradictoires. Validez le bon score avec \`/tournament result\`.`)] });
  }
}
