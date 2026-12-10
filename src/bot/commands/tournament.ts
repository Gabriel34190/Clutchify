import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type ChatInputCommandInteraction,
  InteractionContextType,
} from 'discord.js';
import type { Guild, Match, Tournament, TournamentFormat } from '../../db/schema.js';
import { isAppError, PermissionError, UserError } from '../../lib/errors.js';
import { parseUserDate } from '../../lib/time.js';
import { colorToHex, parseColor } from '../../lib/validation.js';
import { BRACKET_THEMES, bracketTheme } from '../../cards/bracketThemes.js';
import { isOrganizer } from '../../services/permissions.js';
import { findTeam, manageableTeams, requireTeam } from '../../services/teams.js';
import {
  cancelTournament,
  confirmResult,
  createTournament,
  declareForfeit,
  disputeResult,
  disqualifyTeam,
  findTournament,
  FORMAT_LABELS,
  getMatch,
  listEntries,
  listTournaments,
  listMatches,
  registerTeam,
  reportResult,
  requireTournament,
  reviewEntry,
  setMatchWinner,
  type Seeding,
  updateBracketStyle,
  startTournament,
  teamNames,
  withdrawTeam,
  type EntryWithTeam,
} from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { announce, logToGuild, readAttachmentText, saveAttachment } from '../discord.js';
import { reply } from '../respond.js';
import { cid, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, infoEmbed, matchLine, successEmbed, warningEmbed } from '../ui/embeds.js';
import { buildLivePanel, winnerButtons } from '../views/livePanel.js';
import { slugify, tournamentChanged, writeTournamentFiles } from '../tournamentSync.js';
import { importTournament, parseTournamentFile, snapshotToCsv, tournamentSnapshot } from '../../services/tournamentFiles.js';
import { castVote, closeMvpPoll, getPoll, latestTournamentPoll, openMvpPoll, setPollMessage } from '../../services/mvpVotes.js';
import { announceMvp, buildPollMessage } from '../views/mvpView.js';
import { buildTournamentDisplay } from '../views/tournamentDisplay.js';
import { announceProgress, buildBracketPreview, buildBracketView, buildTournamentInfo, STATUS_LABELS, tournamentButtons, trackInfoMessage } from '../views/tournamentView.js';

const formatChoices = (Object.keys(FORMAT_LABELS) as TournamentFormat[]).map((f) => ({ name: FORMAT_LABELS[f], value: f }));
const bestOf = [1, 3, 5, 7].map((n) => ({ name: `Bo${n}`, value: n }));
const SEEDING_LABELS: Record<Seeding, string> = { registration: 'ordre d’inscription', random: 'tirage au sort', stats: 'selon les stats (poules équilibrées)' };
const seedingFromCode = (code: string | undefined): Seeding => (code === 'r' ? 'random' : code === 'x' ? 'stats' : 'registration');

/** CSV + JSON files of a tournament, as Discord attachments. */
async function tournamentAttachments(ctx: AppContext, guildId: string, tournamentId: string, format: 'csv' | 'json' | 'both' = 'both'): Promise<AttachmentBuilder[]> {
  const snap = await tournamentSnapshot(ctx.db, guildId, tournamentId);
  const base = `${slugify(snap.tournament.name)}-${tournamentId.slice(0, 8)}`;
  const out: AttachmentBuilder[] = [];
  if (format !== 'json') out.push(new AttachmentBuilder(Buffer.from(snapshotToCsv(snap), 'utf8'), { name: `${base}.csv` }));
  if (format !== 'csv') out.push(new AttachmentBuilder(Buffer.from(JSON.stringify(snap, null, 2), 'utf8'), { name: `${base}.json` }));
  return out;
}
const themeChoices = BRACKET_THEMES.map((t) => ({ name: t.label, value: t.id }));
const optionalColor = (raw: string | null, field: string): number | null | undefined => {
  if (raw === null) return undefined;
  if (/^(aucune|none|non|-)$/i.test(raw.trim())) return null;
  return parseColor(raw, field);
};

const data = new SlashCommandBuilder()
  .setName('tournament')
  .setDescription('Tournois et compétitions')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s
      .setName('create')
      .setDescription('Créer un tournoi (organisateurs)')
      .addStringOption((o) => o.setName('name').setDescription('Nom').setRequired(true).setMinLength(3).setMaxLength(60))
      .addStringOption((o) => o.setName('game').setDescription('Jeu').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('format').setDescription('Format').setRequired(true).addChoices(...formatChoices))
      .addIntegerOption((o) => o.setName('max_teams').setDescription('Nombre maximal d’équipes').setRequired(true).setMinValue(2).setMaxValue(128))
      .addStringOption((o) => o.setName('starts_at').setDescription('Début : JJ/MM/AAAA HH:MM (heure du serveur)'))
      .addIntegerOption((o) => o.setName('best_of').setDescription('Format des matchs').addChoices(...bestOf))
      .addIntegerOption((o) => o.setName('final_best_of').setDescription('Format de la finale').addChoices(...bestOf))
      .addIntegerOption((o) => o.setName('min_roster').setDescription('Effectif minimum par équipe').setMinValue(1).setMaxValue(20))
      .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(1000))
      .addStringOption((o) => o.setName('requirements').setDescription('Conditions de participation').setMaxLength(500))
      .addIntegerOption((o) => o.setName('swiss_rounds').setDescription('Suisse : nombre de rondes (défaut : log2 des équipes)').setMinValue(1).setMaxValue(15))
      .addIntegerOption((o) => o.setName('groups').setDescription('Groupes : nombre de groupes').setMinValue(1).setMaxValue(16))
      .addIntegerOption((o) => o.setName('advance_per_group').setDescription('Groupes + Playoffs : qualifiés par groupe').setMinValue(1).setMaxValue(8))
      .addAttachmentOption((o) => o.setName('logo').setDescription('Logo du tournoi'))
      .addAttachmentOption((o) => o.setName('banner').setDescription('Bannière du tournoi'))
      .addStringOption((o) => o.setName('bracket_theme').setDescription('Thème de couleur du bracket').addChoices(...themeChoices))
      .addStringOption((o) => o.setName('bracket_color').setDescription('Couleur perso du bracket, ex. #ff2d95 (remplace celle du thème)').setMaxLength(7))
      .addBooleanOption((o) => o.setName('bracket_neon').setDescription('Effet néon sur le bracket (oui par défaut)'))
      .addAttachmentOption((o) => o.setName('bracket_background').setDescription('Image de fond du bracket')),
  )
  .addSubcommand((s) =>
    s
      .setName('list')
      .setDescription('Lister les tournois')
      .addStringOption((o) =>
        o
          .setName('status')
          .setDescription('Filtrer')
          .addChoices({ name: 'Actifs', value: 'active' }, { name: 'Terminés', value: 'completed' }, { name: 'Tous', value: 'all' }),
      ),
  )
  .addSubcommand((s) => s.setName('info').setDescription('Fiche d’un tournoi').addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) =>
    s
      .setName('register')
      .setDescription('Inscrire ton équipe')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('withdraw')
      .setDescription('Retirer ton équipe (avant le début)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) => s.setName('entries').setDescription('Valider les inscriptions (organisateurs)').addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) =>
    s
      .setName('start')
      .setDescription('Lancer le tournoi et générer le bracket (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) =>
        o.setName('seeding').setDescription('Têtes de série').addChoices({ name: 'Ordre d’inscription', value: 'registration' }, { name: 'Tirage au sort', value: 'random' }, { name: 'Selon les stats (poules équilibrées)', value: 'stats' }),
      ),
  )
  .addSubcommand((s) => s.setName('bracket').setDescription('Bracket / classement').addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) => s.setName('matches').setDescription('Matchs à jouer').addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) =>
    s
      .setName('result')
      .setDescription('Déclarer un score (capitaines / organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('score1').setDescription('Score de l’équipe 1 (à gauche)').setRequired(true).setMinValue(0).setMaxValue(99))
      .addIntegerOption((o) => o.setName('score2').setDescription('Score de l’équipe 2 (à droite)').setRequired(true).setMinValue(0).setMaxValue(99)),
  )
  .addSubcommand((s) =>
    s
      .setName('forfeit')
      .setDescription('Déclarer un forfait')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('team').setDescription('Équipe forfait').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) => s.setName('standings').setDescription('Classement du tournoi').addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((s) =>
    s
      .setName('disqualify')
      .setDescription('Disqualifier une équipe (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('live')
      .setDescription('Panneau live : ajouter les équipes, lancer, cliquer sur les vainqueurs (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('style')
      .setDescription('Personnaliser le bracket : thème, couleur, néon, fond, logo (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('theme').setDescription('Thème de couleur').addChoices(...themeChoices))
      .addStringOption((o) => o.setName('color').setDescription('Couleur perso, ex. #ff2d95 ; « aucune » pour revenir au thème').setMaxLength(7))
      .addBooleanOption((o) => o.setName('neon').setDescription('Effet néon'))
      .addAttachmentOption((o) => o.setName('background').setDescription('Nouvelle image de fond'))
      .addBooleanOption((o) => o.setName('remove_background').setDescription('Retirer l’image de fond'))
      .addAttachmentOption((o) => o.setName('logo').setDescription('Logo du tournoi (affiché sur le bracket)')),
  )
  .addSubcommand((s) =>
    s
      .setName('display')
      .setDescription('Affichage complet d’un tournoi (par nom ou ID)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi (nom ou ID à 8 caractères)').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('export')
      .setDescription('Télécharger le tournoi en CSV et/ou JSON')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('format').setDescription('Format').addChoices({ name: 'CSV + JSON', value: 'both' }, { name: 'CSV (Excel)', value: 'csv' }, { name: 'JSON', value: 'json' })),
  )
  .addSubcommand((s) =>
    s
      .setName('import')
      .setDescription('Reprendre un tournoi depuis un fichier CSV ou JSON (organisateurs)')
      .addAttachmentOption((o) => o.setName('file').setDescription('Fichier .csv ou .json (export Clutchify)').setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName('mvp-vote')
      .setDescription('Lancer un vote de la communauté pour le MVP (organisateurs)')
      .addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('match').setDescription('Un match précis (sinon : MVP du tournoi)').setAutocomplete(true))
      .addIntegerOption((o) => o.setName('hours').setDescription('Durée du vote en heures (24 par défaut)').setMinValue(1).setMaxValue(168)),
  )
  .addSubcommand((s) => s.setName('cancel').setDescription('Annuler le tournoi (organisateurs)').addStringOption((o) => o.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)));

function entriesView(t: Tournament, pending: EntryWithTeam[]) {
  const shown = pending.slice(0, 5);
  const e = brandEmbed()
    .setTitle(`📝 Inscriptions en attente — ${t.name}`)
    .setDescription(shown.length ? shown.map((x) => `• **${x.team.name}** (par <@${x.registeredBy}>)`).join('\n') + (pending.length > 5 ? `\n… et ${pending.length - 5} autre(s)` : '') : '_Aucune inscription en attente._');
  const rows = shown.map((x) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(cid('tn', 'eok', x.id)).setLabel(`Valider ${x.team.name}`.slice(0, 80)).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(cid('tn', 'eno', x.id)).setLabel('Refuser').setStyle(ButtonStyle.Danger),
    ),
  );
  return { embeds: [e], components: rows };
}

export function reportButtons(m: Match) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(cid('mt', 'ok', m.id)).setLabel('Confirmer le score').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(cid('mt', 'no', m.id)).setLabel('Contester').setEmoji('⚠️').setStyle(ButtonStyle.Danger),
  );
}

async function notifyPendingEntry(ctx: AppContext, g: Guild, t: Tournament, entry: EntryWithTeam) {
  await logToGuild(ctx, g, {
    embeds: [infoEmbed('📝 Nouvelle inscription', `**${entry.team.name}** demande à participer à **${t.name}** (par <@${entry.registeredBy}>).`)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(cid('tn', 'eok', entry.id)).setLabel('Valider').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(cid('tn', 'eno', entry.id)).setLabel('Refuser').setStyle(ButtonStyle.Danger),
      ),
    ],
  });
}

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  const tournament = async () => findTournament(ctx.db, actor.guildId, i.options.getString('tournament', true));
  switch (sub) {
    case 'create': {
      if (!isOrganizer(actor)) throw new UserError('Seuls les organisateurs peuvent créer des tournois.');
      const startsRaw = i.options.getString('starts_at');
      const startsAt = startsRaw ? parseUserDate(startsRaw, guild.timezone) : null;
      const logo = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('logo'), 'tournament_logo', i.user.id);
      const banner = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('banner'), 'tournament_banner', i.user.id);
      const t = await createTournament(ctx.db, actor, {
        name: i.options.getString('name', true),
        game: i.options.getString('game', true),
        format: i.options.getString('format', true) as TournamentFormat,
        maxTeams: i.options.getInteger('max_teams', true),
        startsAt,
        bestOf: i.options.getInteger('best_of') ?? 1,
        finalBestOf: i.options.getInteger('final_best_of'),
        minRosterSize: i.options.getInteger('min_roster') ?? 1,
        description: i.options.getString('description'),
        requirements: i.options.getString('requirements'),
        swissRounds: i.options.getInteger('swiss_rounds'),
        groupCount: i.options.getInteger('groups'),
        advancePerGroup: i.options.getInteger('advance_per_group'),
        logoMediaId: logo,
        bannerMediaId: banner,
        bracketTheme: i.options.getString('bracket_theme'),
        bracketColor: optionalColor(i.options.getString('bracket_color'), 'Couleur du bracket') ?? null,
        bracketNeon: i.options.getBoolean('bracket_neon'),
        bracketBgMediaId: await saveAttachment(ctx, actor.guildId, i.options.getAttachment('bracket_background'), 'bracket_background', i.user.id),
      });
      const info = await buildTournamentInfo(ctx, t);
      await reply(i, { content: `🎉 Tournoi créé, inscriptions ouvertes ! Lance-le avec \`/tournament start\` quand les équipes sont validées.`, ...info, components: [tournamentButtons(t)] });
      await trackInfoMessage(ctx, t, await i.fetchReply());
      return;
    }
    case 'list': {
      const filter = i.options.getString('status') ?? 'active';
      const list = await listTournaments(ctx.db, actor.guildId, filter === 'active' ? ['registration', 'ongoing'] : filter === 'completed' ? ['completed', 'cancelled'] : undefined);
      await reply(i, { embeds: [infoEmbed('🏆 Tournois', list.length ? list.map((t) => `• **${t.name}** · ${t.game} · ${FORMAT_LABELS[t.format]} · ${STATUS_LABELS[t.status]}`).join('\n') : '_Aucun tournoi._')] });
      return;
    }
    case 'info': {
      const t = await tournament();
      await reply(i, { ...(await buildTournamentInfo(ctx, t)), components: [tournamentButtons(t)] });
      await trackInfoMessage(ctx, t, await i.fetchReply());
      return;
    }
    case 'register': {
      const t = await tournament();
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const entry = await registerTeam(ctx.db, actor, t.id, team.id);
      await tournamentChanged(ctx, actor.guildId, t.id);
      if (entry.status === 'pending') await notifyPendingEntry(ctx, guild, t, entry);
      await reply(i, { embeds: [successEmbed('Inscription enregistrée', entry.status === 'approved' ? `**${team.name}** est inscrite à **${t.name}**.` : `**${team.name}** est inscrite à **${t.name}** — en attente de validation par un organisateur.`)] });
      return;
    }
    case 'withdraw': {
      const t = await tournament();
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      await withdrawTeam(ctx.db, actor, t.id, team.id);
      await tournamentChanged(ctx, actor.guildId, t.id);
      await reply(i, { embeds: [successEmbed('Inscription retirée', `**${team.name}** ne participe plus à **${t.name}**.`)] });
      return;
    }
    case 'entries': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const t = await tournament();
      await reply(i, entriesView(t, await listEntries(ctx.db, t.id, ['pending'])));
      return;
    }
    case 'start': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const t = await tournament();
      const approved = await listEntries(ctx.db, t.id, ['approved']);
      const pending = await listEntries(ctx.db, t.id, ['pending']);
      const seeding = i.options.getString('seeding') ?? 'registration';
      await reply(i, {
        embeds: [
          warningEmbed(
            `Lancer ${t.name} ?`,
            `**${approved.length}** équipe(s) validée(s) · format ${FORMAT_LABELS[t.format]} · têtes de série : ${SEEDING_LABELS[seeding as Seeding] ?? 'ordre d’inscription'}.${pending.length ? `\n⚠️ ${pending.length} inscription(s) en attente seront refusées.` : ''}\n\nLe bracket sera généré et les inscriptions fermées. Cette action est **irréversible**.`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(cid('tn', 'start', t.id, seeding === 'random' ? 'r' : seeding === 'stats' ? 'x' : 's')).setLabel('Lancer le tournoi').setEmoji('🚀').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(cid('tn', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    case 'display': {
      const t = await tournament();
      await reply(i, await buildTournamentDisplay(ctx, t));
      return;
    }
    case 'export': {
      const t = await tournament();
      const format = (i.options.getString('format') ?? 'both') as 'csv' | 'json' | 'both';
      await reply(i, {
        embeds: [infoEmbed(`📥 Export — ${t.name}`, 'Le CSV s’ouvre dans Excel (une ligne par match). Le JSON contient tout le tournoi et peut être réimporté avec `/tournament import`.')],
        files: await tournamentAttachments(ctx, actor.guildId, t.id, format),
      });
      return;
    }
    case 'import': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const att = i.options.getAttachment('file', true);
      const snap = parseTournamentFile(await readAttachmentText(att), att.name);
      const res = await importTournament(ctx.db, actor, snap);
      await writeTournamentFiles(ctx, actor.guildId, res.tournament.id).catch(() => null);
      const info = await buildTournamentInfo(ctx, res.tournament);
      await reply(i, {
        content: `📂 Tournoi **${res.tournament.name}** importé : ${res.matches} match(s)${res.createdTeams.length ? `, équipe(s) créée(s) : ${res.createdTeams.join(', ')}` : ''}. ${res.tournament.status === 'ongoing' ? 'Il reprend là où il s’était arrêté : continue avec `/tournament live`.' : ''}`,
        ...info,
        components: [tournamentButtons(res.tournament)],
      });
      await trackInfoMessage(ctx, res.tournament, await i.fetchReply());
      return;
    }
    case 'mvp-vote': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const t = await tournament();
      const matchId = i.options.getString('match');
      if (matchId) {
        const m = await getMatch(ctx.db, actor.guildId, matchId);
        if (m.tournamentId !== t.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
      }
      const poll = await openMvpPoll(ctx.db, actor, { tournamentId: t.id, matchId, hours: i.options.getInteger('hours') ?? 24 });
      await reply(i, await buildPollMessage(ctx, poll));
      const msg = await i.fetchReply();
      await setPollMessage(ctx.db, poll.id, msg.channelId, msg.id);
      return;
    }
    case 'style': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const current = await tournament();
      const color = optionalColor(i.options.getString('color'), 'Couleur');
      const bg = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('background'), 'bracket_background', i.user.id);
      const logo = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('logo'), 'tournament_logo', i.user.id);
      const t = await updateBracketStyle(ctx.db, actor, current.id, {
        theme: i.options.getString('theme'),
        color,
        neon: i.options.getBoolean('neon'),
        backgroundMediaId: bg ?? (i.options.getBoolean('remove_background') ? null : undefined),
        logoMediaId: logo,
      });
      const theme = bracketTheme(t.bracketTheme);
      const lines = [
        `Thème : **${theme.label}**${t.bracketColor !== null ? ` · couleur perso \`${colorToHex(t.bracketColor)}\`` : ''}`,
        `Néon : **${t.bracketNeon ? 'activé' : 'désactivé'}** · Fond : **${t.bracketBgMediaId ? 'image perso' : 'dégradé du thème'}**`,
        'Les logos des équipes s’affichent automatiquement (`/team edit`), et le champion reçoit sa couronne à la fin.',
      ];
      const preview = await buildBracketPreview(ctx, t);
      const embed = brandEmbed(t.bracketColor ?? parseColor(theme.accent)).setTitle(`🎨 Style du bracket — ${t.name}`).setDescription(lines.join('\n'));
      if (preview) embed.setImage('attachment://bracket.png');
      else embed.setFooter({ text: 'Ce format se joue en classement : le style s’applique aux playoffs éventuels.' });
      await reply(i, { embeds: [embed], files: preview ? [preview] : [] });
      await tournamentChanged(ctx, actor.guildId, t.id);
      return;
    }
    case 'live': {
      if (!isOrganizer(actor)) throw new UserError('Le panneau live est réservé aux organisateurs.');
      await reply(i, await buildLivePanel(ctx, await tournament()));
      return;
    }
    case 'bracket':
    case 'standings': {
      const t = await tournament();
      await reply(i, await buildBracketView(ctx, t));
      return;
    }
    case 'matches': {
      const t = await tournament();
      const ms = (await listMatches(ctx.db, t.id)).filter((m) => m.status === 'ready' || m.status === 'reported');
      const names = await teamNames(ctx.db, ms.flatMap((m) => [m.team1Id, m.team2Id]));
      await reply(i, { embeds: [infoEmbed(`🎮 Matchs à jouer — ${t.name}`, ms.length ? ms.map((m) => matchLine(m, names)).join('\n') : '_Aucun match en attente._')] });
      return;
    }
    case 'result': {
      const t = await tournament();
      const matchId = i.options.getString('match', true);
      const m = await getMatch(ctx.db, actor.guildId, matchId);
      if (m.tournamentId !== t.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
      const res = await reportResult(ctx.db, actor, m.id, i.options.getInteger('score1', true), i.options.getInteger('score2', true));
      const names = await teamNames(ctx.db, [m.team1Id, m.team2Id]);
      if (res.status === 'validated') {
        await reply(i, { embeds: [successEmbed('Résultat validé', matchLine(res.progress.match, names))] });
        await announceProgress(ctx, guild, await requireTournament(ctx.db, actor.guildId, t.id), res.progress);
      } else if (res.status === 'reported') {
        const opponentTeam = res.match.reportedByTeamId === m.team1Id ? m.team2Id : m.team1Id;
        await reply(i, { embeds: [successEmbed('Score déclaré', `${matchLine(res.match, names)}\nL’équipe adverse doit confirmer.`)] });
        await i.followUp({
          content: `📝 Score déclaré par <@${i.user.id}> pour **${t.name}**. Capitaine de **${names.get(opponentTeam!)?.name ?? 'l’adversaire'}**, confirme ou conteste :`,
          embeds: [brandEmbed().setDescription(matchLine(res.match, names))],
          components: [reportButtons(res.match)],
        });
      } else {
        await reply(i, { embeds: [warningEmbed('Scores contradictoires', `Ton score ne correspond pas à celui déclaré par l’adversaire (${res.match.reportedScore1} – ${res.match.reportedScore2}). Un organisateur doit trancher avec \`/tournament result\`.`)] });
        await logToGuild(ctx, guild, { embeds: [warningEmbed('Litige de score', `Match #${m.number} de **${t.name}** : déclarations contradictoires. Validez le bon score avec \`/tournament result\`.`)] });
      }
      return;
    }
    case 'forfeit': {
      const t = await tournament();
      const m = await getMatch(ctx.db, actor.guildId, i.options.getString('match', true));
      if (m.tournamentId !== t.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
      const team = await findTeam(ctx.db, actor.guildId, i.options.getString('team', true));
      const progress = await declareForfeit(ctx.db, actor, m.id, team.id);
      await reply(i, { embeds: [successEmbed('Forfait enregistré', `**${team.name}** déclare forfait pour le match #${m.number}.`)] });
      await announceProgress(ctx, guild, await requireTournament(ctx.db, actor.guildId, t.id), progress);
      return;
    }
    case 'disqualify':
    case 'cancel': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const t = await tournament();
      const team = sub === 'disqualify' ? await findTeam(ctx.db, actor.guildId, i.options.getString('team', true)) : null;
      await reply(i, {
        embeds: [
          warningEmbed(
            team ? `Disqualifier ${team.name} ?` : `Annuler ${t.name} ?`,
            team ? `Tous les matchs restants de **${team.name}** seront perdus par forfait. Action **irréversible**.` : 'Les matchs non joués seront annulés. Les résultats déjà validés restent dans les statistiques. Action **irréversible**.',
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(team ? cid('tn', 'dq', t.id, team.id) : cid('tn', 'cancel', t.id)).setLabel('Confirmer').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(cid('tn', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
  }
}

export const tournamentCommand: SlashCommand = {
  data,
  defer: (i) => (['info', 'list', 'live', 'style', 'display', 'mvp-vote', 'import', 'bracket', 'standings', 'matches', 'create', 'result', 'forfeit'].includes(i.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (i) => ['bracket', 'standings', 'live', 'style', 'display', 'export', 'import'].includes(i.options.getSubcommand()),
  execute,
};

export const tournamentComponents: ComponentHandler = {
  prefix: 'tn',
  async handle(ctx, i, action, args) {
    const { actor, guild } = await actorFrom(ctx, i);
    switch (action) {
      case 'teams': {
        const t = await requireTournament(ctx.db, actor.guildId, args[0]!);
        const entries = await listEntries(ctx.db, t.id, ['approved', 'pending', 'disqualified']);
        const icon = { approved: '✅', pending: '⏳', disqualified: '⛔' } as Record<string, string>;
        await reply(i, { ephemeral: true, embeds: [infoEmbed(`🛡️ Équipes — ${t.name}`, entries.length ? entries.map((e) => `${icon[e.status] ?? ''} **${e.team.name}**${e.seed ? ` (tête de série ${e.seed})` : ''}`).join('\n') : '_Aucune équipe inscrite._')] });
        return;
      }
      case 'export': {
        await reply(i, { ephemeral: true, content: '📥 Fichiers du tournoi :', files: await tournamentAttachments(ctx, actor.guildId, args[0]!) });
        return;
      }
      case 'mvp': {
        // A vote is open: show it to whoever clicked (they can vote right here).
        const current = await latestTournamentPoll(ctx.db, args[0]!);
        if (current && current.status === 'open' && current.closesAt.getTime() > Date.now()) {
          await reply(i, { ephemeral: true, ...(await buildPollMessage(ctx, current)) });
          return;
        }
        // No vote yet: an organizer opens one (24 h) and posts it in this channel.
        if (!isOrganizer(actor)) throw new UserError('Aucun vote MVP en cours pour ce tournoi. Un organisateur peut en lancer un avec ce bouton.');
        const poll = await openMvpPoll(ctx.db, actor, { tournamentId: args[0]!, hours: 24 });
        await reply(i, await buildPollMessage(ctx, poll));
        const msg = await i.fetchReply();
        await setPollMessage(ctx.db, poll.id, msg.channelId, msg.id);
        return;
      }
      case 'bracket': {
        if (!i.isButton()) return;
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        await reply(i, await buildBracketView(ctx, await requireTournament(ctx.db, actor.guildId, args[0]!)));
        return;
      }
      case 'reg': {
        const t = await requireTournament(ctx.db, actor.guildId, args[0]!);
        const teams = (await manageableTeams(ctx.db, actor)).filter((x) => x.game.toLowerCase() === t.game.toLowerCase());
        if (teams.length === 0) throw new UserError(`Tu ne gères aucune équipe ${t.game} (capitaine ou manager requis).`);
        if (teams.length === 1) {
          const entry = await registerTeam(ctx.db, actor, t.id, teams[0]!.id);
          await tournamentChanged(ctx, actor.guildId, t.id);
          if (entry.status === 'pending') await notifyPendingEntry(ctx, guild, t, entry);
          await reply(i, { ephemeral: true, embeds: [successEmbed('Inscription enregistrée', `**${teams[0]!.name}** → **${t.name}**${entry.status === 'pending' ? ' (en attente de validation)' : ''}.`)] });
          return;
        }
        await reply(i, {
          ephemeral: true,
          content: 'Quelle équipe inscrire ?',
          components: [
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId(cid('tn', 'regsel', t.id))
                .setPlaceholder('Choisis une équipe')
                .addOptions(teams.slice(0, 25).map((x) => ({ label: x.name.slice(0, 100), value: x.id }))),
            ),
          ],
        });
        return;
      }
      case 'regsel': {
        if (!i.isStringSelectMenu()) return;
        const t = await requireTournament(ctx.db, actor.guildId, args[0]!);
        const team = await requireTeam(ctx.db, actor.guildId, i.values[0]!);
        const entry = await registerTeam(ctx.db, actor, t.id, team.id);
        await tournamentChanged(ctx, actor.guildId, t.id);
        if (entry.status === 'pending') await notifyPendingEntry(ctx, guild, t, entry);
        await i.update({ content: '', embeds: [successEmbed('Inscription enregistrée', `**${team.name}** → **${t.name}**${entry.status === 'pending' ? ' (en attente de validation)' : ''}.`)], components: [] });
        return;
      }
      case 'eok':
      case 'eno': {
        if (!i.isButton()) return;
        const entry = await reviewEntry(ctx.db, actor, Number(args[0]), action === 'eok');
        await tournamentChanged(ctx, actor.guildId, entry.tournamentId);
        await i.update({
          embeds: [action === 'eok' ? successEmbed('Inscription validée', `**${entry.team.name}** participe au tournoi (validée par <@${i.user.id}>).`) : infoEmbed('Inscription refusée', `**${entry.team.name}** a été refusée par <@${i.user.id}>.`)],
          components: [],
        });
        return;
      }
      case 'start': {
        if (!i.isButton()) return;
        await i.deferUpdate();
        const res = await startTournament(ctx.db, actor, args[0]!, seedingFromCode(args[1]));
        await tournamentChanged(ctx, actor.guildId, res.tournament.id);
        await i.editReply({ embeds: [successEmbed('Tournoi lancé !', `${res.matches.length} match(s) généré(s).`)], components: [] });
        const view = await buildBracketView(ctx, res.tournament);
        const ready = res.matches.filter((m) => m.status === 'ready');
        const names = await teamNames(ctx.db, ready.flatMap((m) => [m.team1Id, m.team2Id]));
        await announce(ctx, guild, {
          content: `🚀 **${res.tournament.name}** commence ! Capitaines, déclarez vos scores avec \`/tournament result\`.`,
          ...view,
          embeds: [...view.embeds.slice(0, 1), brandEmbed().setTitle('🎮 Premiers matchs').setDescription(ready.map((m) => matchLine(m, names)).join('\n').slice(0, 4000) || '—')],
        });
        return;
      }
      case 'dq': {
        if (!i.isButton()) return;
        await i.deferUpdate();
        const t = await requireTournament(ctx.db, actor.guildId, args[0]!);
        const reports = await disqualifyTeam(ctx.db, actor, t.id, args[1]!);
        const team = await requireTeam(ctx.db, actor.guildId, args[1]!).catch(() => null);
        await i.editReply({ embeds: [successEmbed('Équipe disqualifiée', `**${team?.name ?? 'L’équipe'}** est disqualifiée de **${t.name}**.`)], components: [] });
        const fresh = await requireTournament(ctx.db, actor.guildId, t.id);
        for (const r of reports) await announceProgress(ctx, guild, fresh, r);
        return;
      }
      case 'cancel': {
        if (!i.isButton()) return;
        const t = await cancelTournament(ctx.db, actor, args[0]!);
        await tournamentChanged(ctx, actor.guildId, t.id);
        await i.update({ embeds: [successEmbed('Tournoi annulé', `**${t.name}** a été annulé.`)], components: [] });
        return;
      }
      case 'abort': {
        if (i.isButton()) await i.update({ embeds: [infoEmbed('Action annulée')], components: [] });
        return;
      }
    }
  },
};

/** Confirm / contest buttons posted after a captain reports a score. */
export const matchReportComponents: ComponentHandler = {
  prefix: 'mt',
  async handle(ctx, i, action, args) {
    if (!i.isButton()) return;
    const { actor, guild } = await actorFrom(ctx, i);
    const m = await getMatch(ctx.db, actor.guildId, args[0]!);
    const names = await teamNames(ctx.db, [m.team1Id, m.team2Id]);
    if (action === 'ok') {
      const progress = await confirmResult(ctx.db, actor, m.id);
      await i.update({ content: `✅ Score confirmé par <@${i.user.id}>.`, embeds: [brandEmbed().setDescription(matchLine(progress.match, names))], components: [], allowedMentions: { parse: [] } });
      const t = m.tournamentId ? await requireTournament(ctx.db, actor.guildId, m.tournamentId) : null;
      await announceProgress(ctx, guild, t, progress);
    } else if (action === 'no') {
      const back = await disputeResult(ctx.db, actor, m.id);
      await i.update({ content: `⚠️ Score contesté par <@${i.user.id}>. Un organisateur doit valider le bon résultat.`, embeds: [brandEmbed().setDescription(matchLine(back, names))], components: [], allowedMentions: { parse: [] } });
      await logToGuild(ctx, guild, { embeds: [warningEmbed('Score contesté', `Match #${m.number} : le score déclaré a été contesté par <@${i.user.id}>. Validez le résultat avec \`/tournament result\`.`)] });
    }
  },
};

/** Live panel (`/tournament live`): organizers add teams, start, and click the winner of each match. */
export const liveComponents: ComponentHandler = {
  prefix: 'lv',
  async handle(ctx, i, action, args) {
    if (i.isModalSubmit()) return;
    const { actor, guild } = await actorFrom(ctx, i);
    if (!isOrganizer(actor)) throw new PermissionError('Seuls les organisateurs utilisent le panneau live.');
    const refresh = async (tournamentId: string) => {
      const t = await requireTournament(ctx.db, actor.guildId, tournamentId);
      await i.editReply({ ...(await buildLivePanel(ctx, t)), attachments: [] });
    };
    switch (action) {
      case 'ref': {
        await i.deferUpdate();
        await refresh(args[0]!);
        return;
      }
      case 'add':
      case 'rm': {
        if (!i.isStringSelectMenu()) return;
        await i.deferUpdate();
        const errors: string[] = [];
        for (const teamId of i.values) {
          try {
            if (action === 'add') await registerTeam(ctx.db, actor, args[0]!, teamId);
            else await withdrawTeam(ctx.db, actor, args[0]!, teamId);
          } catch (e) {
            if (!isAppError(e)) throw e;
            const team = await requireTeam(ctx.db, actor.guildId, teamId).catch(() => null);
            errors.push(`**${team?.name ?? 'Équipe'}** : ${e.message}`);
          }
        }
        await refresh(args[0]!);
        await tournamentChanged(ctx, actor.guildId, args[0]!);
        if (errors.length) await i.followUp({ flags: MessageFlags.Ephemeral, embeds: [warningEmbed(action === 'add' ? 'Équipe(s) non ajoutée(s)' : 'Équipe(s) non retirée(s)', errors.join('\n').slice(0, 4000))] });
        return;
      }
      case 'go': {
        if (!i.isButton()) return;
        await i.deferUpdate();
        const res = await startTournament(ctx.db, actor, args[0]!, seedingFromCode(args[1]));
        await tournamentChanged(ctx, actor.guildId, res.tournament.id);
        await i.editReply({ ...(await buildLivePanel(ctx, res.tournament)), attachments: [] });
        return;
      }
      case 'w': {
        if (!i.isButton()) return;
        const [matchId, slot, panelMessageId] = args;
        await i.deferUpdate();
        const progress = await setMatchWinner(ctx.db, actor, matchId!, slot === '2' ? 2 : 1);
        if (!progress.match.tournamentId) return;
        const t = await requireTournament(ctx.db, actor.guildId, progress.match.tournamentId);
        const panel = await buildLivePanel(ctx, t);
        if (panelMessageId) {
          // Correction prompt (ephemeral): close it, then refresh the panel message itself.
          const names = await teamNames(ctx.db, [progress.match.winnerId]);
          await i.editReply({ content: `✅ Corrigé : **${names.get(progress.match.winnerId!)?.name ?? '?'}** gagne le match #${progress.match.number}.`, embeds: [], components: [] });
          if (i.channel && 'messages' in i.channel) {
            await i.channel.messages.edit(panelMessageId, { ...panel, attachments: [] }).catch((e: unknown) => ctx.logger.warn({ err: e }, 'live panel refresh failed'));
          }
        } else {
          await i.editReply({ ...panel, attachments: [] });
        }
        // announceProgress also refreshes the card and files; otherwise do it directly.
        if (progress.completed) await announceProgress(ctx, guild, t, progress);
        else await tournamentChanged(ctx, actor.guildId, t.id);
        return;
      }
      case 'fix': {
        if (!i.isStringSelectMenu()) return;
        const m = await getMatch(ctx.db, actor.guildId, i.values[0]!);
        const names = await teamNames(ctx.db, [m.team1Id, m.team2Id]);
        await i.reply({
          flags: MessageFlags.Ephemeral,
          content: `✏️ Qui a vraiment gagné le match #${m.number} ? (actuellement : **${names.get(m.winnerId!)?.name ?? '?'}**)`,
          components: [winnerButtons(m, names, i.message.id)],
        });
        return;
      }
    }
  },
};

/** MVP vote: members pick a nominee; organizers can close early (otherwise the scheduler closes on time). */
export const mvpComponents: ComponentHandler = {
  prefix: 'mv',
  async handle(ctx, i, action, args) {
    if (!i.guildId) return;
    if (action === 'v') {
      if (!i.isStringSelectMenu()) return;
      const player = await castVote(ctx.db, i.guildId, args[0]!, i.user.id, i.values[0]!);
      await i.reply({ flags: MessageFlags.Ephemeral, content: `✅ Ton vote pour **${player.competitiveName}** est enregistré. Tu peux le changer jusqu’à la fin du vote.` });
      // Refresh the vote count on the public message.
      await i.message.edit(await buildPollMessage(ctx, await getPoll(ctx.db, i.guildId, args[0]!))).catch(() => null);
      return;
    }
    if (action === 'close') {
      if (!i.isButton()) return;
      const { actor, guild } = await actorFrom(ctx, i);
      await i.deferUpdate();
      const res = await closeMvpPoll(ctx.db, actor, actor.guildId, args[0]!);
      await i.editReply(await buildPollMessage(ctx, res.poll));
      await announceMvp(ctx, guild, res);
    }
  },
};
