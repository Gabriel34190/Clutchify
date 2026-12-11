/**
 * File: tournamentStart.ts
 * Description: Starting a tournament from Discord, by click or automatically once it is full.
 * Responsibilities:
 * - Build the start confirmation (command and "Lancer" button of the tournament card).
 * - Announce the start: bracket, first matches and a "Déclarer un score" button.
 * - Auto-start a tournament as soon as its approved teams reach the maximum.
 * Interactions: startTournament (service), tournamentChanged (card + files), announce (channel).
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type EmbedBuilder } from 'discord.js';
import type { Guild, Match, Tournament } from '../db/schema.js';
import { ConflictError } from '../lib/errors.js';
import { Level, type Actor } from '../services/permissions.js';
import { FORMAT_LABELS, listEntries, requireTournament, startTournament, teamNames, type Seeding } from '../services/tournaments.js';
import type { AppContext } from './context.js';
import { announce } from './discord.js';
import { tournamentChanged } from './tournamentSync.js';
import { customId } from './types.js';
import { brandEmbed, matchLine, warningEmbed } from './ui/embeds.js';
import { buildBracketView, reportScoreButton } from './views/tournamentView.js';

export const SEEDING_LABELS: Record<Seeding, string> = { registration: 'ordre d’inscription', random: 'tirage au sort', stats: 'selon les stats (poules équilibrées)' };

const SEEDING_CODES: Record<Seeding, string> = { registration: 's', random: 'r', stats: 'x' };

export const seedingFromCode = (code: string | undefined): Seeding => (code === 'r' ? 'random' : code === 'x' ? 'stats' : 'registration');

/** "Launch ?" confirmation with the seeding choice baked into the button. */
export async function buildStartConfirmation(context: AppContext, tournament: Tournament, seeding: Seeding = 'registration'): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const approved = await listEntries(context.db, tournament.id, ['approved']);
  const pending = await listEntries(context.db, tournament.id, ['pending']);
  return {
    embeds: [
      warningEmbed(
        `Lancer ${tournament.name} ?`,
        `**${approved.length}** équipe(s) validée(s) · format ${FORMAT_LABELS[tournament.format]} · têtes de série : ${SEEDING_LABELS[seeding]}.${pending.length ? `\n⚠️ ${pending.length} inscription(s) en attente seront refusées.` : ''}\n\nLe bracket sera généré et les inscriptions fermées. Cette action est **irréversible**.`,
      ),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(customId('tn', 'start', tournament.id, SEEDING_CODES[seeding])).setLabel('Lancer le tournoi').setEmoji('🚀').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(customId('tn', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

/** Public start announcement: bracket, first matches, and the button to report scores. */
export async function announceTournamentStart(context: AppContext, guildSettings: Guild, tournament: Tournament, matches: Match[], automatic = false): Promise<void> {
  const view = await buildBracketView(context, tournament);
  const ready = matches.filter((match) => match.status === 'ready');
  const names = await teamNames(context.db, ready.flatMap((match) => [match.team1Id, match.team2Id]));
  await announce(context, guildSettings, {
    content: `🚀 **${tournament.name}** commence${automatic ? ' (tournoi complet, lancement automatique)' : ''} ! Capitaines, cliquez sur **📝 Déclarer un score** après chaque match.`,
    ...view,
    embeds: [...view.embeds.slice(0, 1), brandEmbed().setTitle('🎮 Premiers matchs').setDescription(ready.map((match) => matchLine(match, names)).join('\n').slice(0, 4000) || '—')],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(reportScoreButton(tournament.id))],
  });
}

/**
 * Starts the tournament when its approved teams reach the maximum. Called after every
 * registration or approval; best effort, it never throws. The bot itself is the actor.
 */
export async function autoStartIfFull(context: AppContext, guildSettings: Guild, tournamentId: string): Promise<boolean> {
  try {
    const tournament = await requireTournament(context.db, guildSettings.id, tournamentId);
    if (tournament.status !== 'registration') return false;
    const approved = await listEntries(context.db, tournament.id, ['approved']);
    if (approved.length < tournament.maxTeams) return false;
    const botActor: Actor = { guildId: guildSettings.id, userId: context.client.user?.id ?? 'clutchify', level: Level.ORGANIZER };
    const result = await startTournament(context.db, botActor, tournament.id);
    await tournamentChanged(context, guildSettings.id, result.tournament.id);
    await announceTournamentStart(context, guildSettings, result.tournament, result.matches, true);
    context.logger.info({ tournamentId, guild: guildSettings.id }, 'tournament auto-started');
    return true;
  } catch (error) {
    // Another click started it at the same moment: nothing to do.
    if (error instanceof ConflictError) return false;
    context.logger.warn({ err: error, tournamentId }, 'tournament auto-start failed');
    return false;
  }
}
