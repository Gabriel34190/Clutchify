import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  type AttachmentBuilder,
  type EmbedBuilder,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { EMBED_COLORS } from '../../cards/theme.js';
import type { Match, Tournament } from '../../db/schema.js';
import { listTeams } from '../../services/teams.js';
import { FORMAT_LABELS, listEntries, listMatches, teamNames } from '../../services/tournaments.js';
import type { AppContext } from '../context.js';
import { customId } from '../types.js';
import { brandEmbed, truncate } from '../ui/embeds.js';
import { buildBracketView, STATUS_LABELS } from './tournamentView.js';

export interface LivePanel {
  content: string;
  embeds: EmbedBuilder[];
  files: AttachmentBuilder[];
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
}

/** Match buttons shown at once (Discord allows 5 rows: 3 matches + correction menu + refresh). */
export const LIVE_MATCH_ROWS = 3;

const label = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function refreshRow(tournament: Tournament) {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('lv', 'ref', tournament.id)).setLabel('Actualiser').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
  );
}

/** Two "this team won" buttons for a match. `panelMessageId` is set when the buttons live outside the panel. */
export function winnerButtons(match: Match, names: Map<string, { name: string }>, panelMessageId?: string) {
  const extra = panelMessageId ? [panelMessageId] : [];
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('lv', 'num', match.id)).setLabel(`#${match.number}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(customId('lv', 'w', match.id, 1, ...extra)).setLabel(label(names.get(match.team1Id!)?.name ?? 'Équipe 1')).setEmoji('🏆').setStyle(match.winnerId && match.winnerId === match.team1Id ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(customId('lv', 'w', match.id, 2, ...extra)).setLabel(label(names.get(match.team2Id!)?.name ?? 'Équipe 2')).setEmoji('🏆').setStyle(match.winnerId && match.winnerId === match.team2Id ? ButtonStyle.Success : ButtonStyle.Primary),
  );
}

async function registrationPanel(context: AppContext, tournament: Tournament): Promise<LivePanel> {
  const entries = await listEntries(context.db, tournament.id, ['approved', 'pending']);
  const approved = entries.filter((entry) => entry.status === 'approved');
  const pending = entries.length - approved.length;
  const taken = new Set(entries.map((entry) => entry.teamId));
  const available = (await listTeams(context.db, tournament.guildId, tournament.game)).filter((entry) => !taken.has(entry.id));

  const embed = brandEmbed()
    .setTitle(`🎛️ Panneau live — ${tournament.name}`)
    .setDescription(
      [
        `${FORMAT_LABELS[tournament.format]} · ${tournament.game} · Bo${tournament.bestOf}`,
        '',
        `**Équipes (${approved.length}/${tournament.maxTeams})**`,
        approved.length ? approved.map((entry, index) => `\`${String(index + 1).padStart(2)}\` ${entry.team.name}`).join('\n') : '_Ajoute les équipes avec le menu ci-dessous._',
        pending ? `\n⏳ ${pending} inscription(s) en attente : valide-les avec \`/tournament entries\`, sinon elles seront refusées au lancement.` : '',
        '',
        '**Lancer** : « ordre d’ajout » fait de la 1ʳᵉ équipe ajoutée la tête de série n°1 ; « tirage au sort » mélange tout ; « selon les stats » classe les équipes par leurs résultats (têtes de série séparées, poules équilibrées).',
      ].join('\n'),
    );

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  if (available.length && approved.length < tournament.maxTeams) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId('lv', 'add', tournament.id))
          .setPlaceholder(`➕ Ajouter une équipe${available.length > 25 ? ' (25 premières, sinon /tournament register)' : ''}`)
          .setMinValues(1)
          .setMaxValues(Math.min(available.length, 25, tournament.maxTeams - approved.length))
          .addOptions(available.slice(0, 25).map((entry) => ({ label: label(entry.name, 100), value: entry.id, description: entry.tag ? label(entry.tag, 100) : undefined }))),
      ),
    );
  }
  if (approved.length) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId('lv', 'rm', tournament.id))
          .setPlaceholder('➖ Retirer une équipe')
          .addOptions(approved.slice(0, 25).map((entry) => ({ label: label(entry.team.name, 100), value: entry.teamId }))),
      ),
    );
  }
  rows.push(
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new ButtonBuilder().setCustomId(customId('lv', 'go', tournament.id, 's')).setLabel('Lancer (ordre d’ajout)').setEmoji('🚀').setStyle(ButtonStyle.Success).setDisabled(approved.length < 2),
      new ButtonBuilder().setCustomId(customId('lv', 'go', tournament.id, 'r')).setLabel('Lancer (tirage au sort)').setEmoji('🎲').setStyle(ButtonStyle.Success).setDisabled(approved.length < 2),
      new ButtonBuilder().setCustomId(customId('lv', 'go', tournament.id, 'x')).setLabel('Lancer (selon les stats)').setEmoji('📊').setStyle(ButtonStyle.Success).setDisabled(approved.length < 2),
      new ButtonBuilder().setCustomId(customId('lv', 'ref', tournament.id)).setLabel('Actualiser').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    ),
  );
  return { content: '🎛️ **Panneau live** · réservé aux organisateurs', embeds: [embed], files: [], components: rows };
}

async function ongoingPanel(context: AppContext, tournament: Tournament): Promise<LivePanel> {
  const view = await buildBracketView(context, tournament);
  const tournamentMatches = await listMatches(context.db, tournament.id);
  const open = tournamentMatches.filter((match) => match.status === 'ready' || match.status === 'reported');
  const fixable = tournamentMatches
    .filter((match) => match.status === 'completed' && match.team1Id && match.team2Id)
    .sort((first, second) => (second.completedAt?.getTime() ?? 0) - (first.completedAt?.getTime() ?? 0))
    .slice(0, 25);
  const names = await teamNames(context.db, [...open, ...fixable].flatMap((match) => [match.team1Id, match.team2Id]));

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = open.slice(0, LIVE_MATCH_ROWS).map((match) => winnerButtons(match, names));
  if (fixable.length) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId('lv', 'fix', tournament.id))
          .setPlaceholder('✏️ Corriger un résultat (erreur de clic)')
          .addOptions(
            fixable.map((match) => ({
              label: label(`#${match.number} ${names.get(match.team1Id!)?.name ?? '?'} vs ${names.get(match.team2Id!)?.name ?? '?'}`, 100),
              description: label(`Vainqueur : ${names.get(match.winnerId!)?.name ?? '?'}`, 100),
              value: match.id,
            })),
          ),
      ),
    );
  }
  rows.push(refreshRow(tournament));
  const more = open.length - LIVE_MATCH_ROWS;
  const hint = open.length
    ? `🎛️ **Panneau live** · clique sur l’équipe qui a gagné.${more > 0 ? ` (${more} autre(s) match(s) prêt(s) apparaîtront ensuite)` : ''}`
    : '🎛️ **Panneau live** · en attente des matchs suivants.';
  return { content: hint, embeds: view.embeds, files: view.files, components: rows };
}

async function finishedPanel(context: AppContext, tournament: Tournament): Promise<LivePanel> {
  const view = await buildBracketView(context, tournament);
  const embeds = [...view.embeds];
  if (tournament.status === 'completed' && tournament.winnerTeamId) {
    const names = await teamNames(context.db, [tournament.winnerTeamId, tournament.runnerUpTeamId]);
    const runner = tournament.runnerUpTeamId ? names.get(tournament.runnerUpTeamId) : undefined;
    embeds.unshift(brandEmbed(EMBED_COLORS.gold).setTitle(`👑 ${names.get(tournament.winnerTeamId)?.name ?? 'Champion'} remporte ${tournament.name} !`).setDescription(truncate(`🥇 **${names.get(tournament.winnerTeamId)?.name ?? '?'}**${runner ? `\n🥈 ${runner.name}` : ''}`, 4000)));
  }
  return { content: `🎛️ **Panneau live** · ${STATUS_LABELS[tournament.status]}`, embeds: embeds.slice(0, 10), files: view.files, components: [] };
}

export async function buildLivePanel(context: AppContext, tournament: Tournament): Promise<LivePanel> {
  if (tournament.status === 'registration') return registrationPanel(context, tournament);
  if (tournament.status === 'ongoing') return ongoingPanel(context, tournament);
  return finishedPanel(context, tournament);
}
