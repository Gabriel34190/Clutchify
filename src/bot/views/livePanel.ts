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
import { cid } from '../types.js';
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

const label = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function refreshRow(t: Tournament) {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('lv', 'ref', t.id)).setLabel('Actualiser').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
  );
}

/** Two "this team won" buttons for a match. `panelMessageId` is set when the buttons live outside the panel. */
export function winnerButtons(m: Match, names: Map<string, { name: string }>, panelMessageId?: string) {
  const extra = panelMessageId ? [panelMessageId] : [];
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('lv', 'num', m.id)).setLabel(`#${m.number}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(cid('lv', 'w', m.id, 1, ...extra)).setLabel(label(names.get(m.team1Id!)?.name ?? 'Équipe 1')).setEmoji('🏆').setStyle(m.winnerId && m.winnerId === m.team1Id ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(cid('lv', 'w', m.id, 2, ...extra)).setLabel(label(names.get(m.team2Id!)?.name ?? 'Équipe 2')).setEmoji('🏆').setStyle(m.winnerId && m.winnerId === m.team2Id ? ButtonStyle.Success : ButtonStyle.Primary),
  );
}

async function registrationPanel(ctx: AppContext, t: Tournament): Promise<LivePanel> {
  const entries = await listEntries(ctx.db, t.id, ['approved', 'pending']);
  const approved = entries.filter((e) => e.status === 'approved');
  const pending = entries.length - approved.length;
  const taken = new Set(entries.map((e) => e.teamId));
  const available = (await listTeams(ctx.db, t.guildId, t.game)).filter((x) => !taken.has(x.id));

  const e = brandEmbed()
    .setTitle(`🎛️ Panneau live — ${t.name}`)
    .setDescription(
      [
        `${FORMAT_LABELS[t.format]} · ${t.game} · Bo${t.bestOf}`,
        '',
        `**Équipes (${approved.length}/${t.maxTeams})**`,
        approved.length ? approved.map((x, i) => `\`${String(i + 1).padStart(2)}\` ${x.team.name}`).join('\n') : '_Ajoute les équipes avec le menu ci-dessous._',
        pending ? `\n⏳ ${pending} inscription(s) en attente : valide-les avec \`/tournament entries\`, sinon elles seront refusées au lancement.` : '',
        '',
        '**Lancer** : « ordre d’ajout » fait de la 1ʳᵉ équipe ajoutée la tête de série n°1 ; « tirage au sort » mélange tout ; « selon les stats » classe les équipes par leurs résultats (têtes de série séparées, poules équilibrées).',
      ].join('\n'),
    );

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = [];
  if (available.length && approved.length < t.maxTeams) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(cid('lv', 'add', t.id))
          .setPlaceholder(`➕ Ajouter une équipe${available.length > 25 ? ' (25 premières, sinon /tournament register)' : ''}`)
          .setMinValues(1)
          .setMaxValues(Math.min(available.length, 25, t.maxTeams - approved.length))
          .addOptions(available.slice(0, 25).map((x) => ({ label: label(x.name, 100), value: x.id, description: x.tag ? label(x.tag, 100) : undefined }))),
      ),
    );
  }
  if (approved.length) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(cid('lv', 'rm', t.id))
          .setPlaceholder('➖ Retirer une équipe')
          .addOptions(approved.slice(0, 25).map((x) => ({ label: label(x.team.name, 100), value: x.teamId }))),
      ),
    );
  }
  rows.push(
    new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
      new ButtonBuilder().setCustomId(cid('lv', 'go', t.id, 's')).setLabel('Lancer (ordre d’ajout)').setEmoji('🚀').setStyle(ButtonStyle.Success).setDisabled(approved.length < 2),
      new ButtonBuilder().setCustomId(cid('lv', 'go', t.id, 'r')).setLabel('Lancer (tirage au sort)').setEmoji('🎲').setStyle(ButtonStyle.Success).setDisabled(approved.length < 2),
      new ButtonBuilder().setCustomId(cid('lv', 'go', t.id, 'x')).setLabel('Lancer (selon les stats)').setEmoji('📊').setStyle(ButtonStyle.Success).setDisabled(approved.length < 2),
      new ButtonBuilder().setCustomId(cid('lv', 'ref', t.id)).setLabel('Actualiser').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    ),
  );
  return { content: '🎛️ **Panneau live** · réservé aux organisateurs', embeds: [e], files: [], components: rows };
}

async function ongoingPanel(ctx: AppContext, t: Tournament): Promise<LivePanel> {
  const view = await buildBracketView(ctx, t);
  const ms = await listMatches(ctx.db, t.id);
  const open = ms.filter((m) => m.status === 'ready' || m.status === 'reported');
  const fixable = ms
    .filter((m) => m.status === 'completed' && m.team1Id && m.team2Id)
    .sort((a, b) => (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0))
    .slice(0, 25);
  const names = await teamNames(ctx.db, [...open, ...fixable].flatMap((m) => [m.team1Id, m.team2Id]));

  const rows: ActionRowBuilder<MessageActionRowComponentBuilder>[] = open.slice(0, LIVE_MATCH_ROWS).map((m) => winnerButtons(m, names));
  if (fixable.length) {
    rows.push(
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(cid('lv', 'fix', t.id))
          .setPlaceholder('✏️ Corriger un résultat (erreur de clic)')
          .addOptions(
            fixable.map((m) => ({
              label: label(`#${m.number} ${names.get(m.team1Id!)?.name ?? '?'} vs ${names.get(m.team2Id!)?.name ?? '?'}`, 100),
              description: label(`Vainqueur : ${names.get(m.winnerId!)?.name ?? '?'}`, 100),
              value: m.id,
            })),
          ),
      ),
    );
  }
  rows.push(refreshRow(t));
  const more = open.length - LIVE_MATCH_ROWS;
  const hint = open.length
    ? `🎛️ **Panneau live** · clique sur l’équipe qui a gagné.${more > 0 ? ` (${more} autre(s) match(s) prêt(s) apparaîtront ensuite)` : ''}`
    : '🎛️ **Panneau live** · en attente des matchs suivants.';
  return { content: hint, embeds: view.embeds, files: view.files, components: rows };
}

async function finishedPanel(ctx: AppContext, t: Tournament): Promise<LivePanel> {
  const view = await buildBracketView(ctx, t);
  const embeds = [...view.embeds];
  if (t.status === 'completed' && t.winnerTeamId) {
    const names = await teamNames(ctx.db, [t.winnerTeamId, t.runnerUpTeamId]);
    const runner = t.runnerUpTeamId ? names.get(t.runnerUpTeamId) : undefined;
    embeds.unshift(brandEmbed(EMBED_COLORS.gold).setTitle(`👑 ${names.get(t.winnerTeamId)?.name ?? 'Champion'} remporte ${t.name} !`).setDescription(truncate(`🥇 **${names.get(t.winnerTeamId)?.name ?? '?'}**${runner ? `\n🥈 ${runner.name}` : ''}`, 4000)));
  }
  return { content: `🎛️ **Panneau live** · ${STATUS_LABELS[t.status]}`, embeds: embeds.slice(0, 10), files: view.files, components: [] };
}

export async function buildLivePanel(ctx: AppContext, t: Tournament): Promise<LivePanel> {
  if (t.status === 'registration') return registrationPanel(ctx, t);
  if (t.status === 'ongoing') return ongoingPanel(ctx, t);
  return finishedPanel(ctx, t);
}
