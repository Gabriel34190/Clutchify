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
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed, infoEmbed, matchLine, successEmbed, warningEmbed } from '../ui/embeds.js';
import { buildLivePanel, winnerButtons } from '../views/livePanel.js';
import { slugify, tournamentChanged, writeTournamentFiles } from '../tournamentSync.js';
import { importTournament, parseTournamentFile, snapshotToCsv, tournamentSnapshot } from '../../services/tournamentFiles.js';
import { castVote, closeMvpPoll, getPoll, latestTournamentPoll, openMvpPoll, setPollMessage } from '../../services/mvpVotes.js';
import { announceMvp, buildPollMessage } from '../views/mvpView.js';
import { buildTournamentDisplay } from '../views/tournamentDisplay.js';
import { announceProgress, buildBracketPreview, buildBracketView, buildTournamentInfo, STATUS_LABELS, tournamentButtons, trackInfoMessage } from '../views/tournamentView.js';

const formatChoices = (Object.keys(FORMAT_LABELS) as TournamentFormat[]).map((format) => ({ name: FORMAT_LABELS[format], value: format }));
const bestOfChoices = [1, 3, 5, 7].map((bestOf) => ({ name: `Bo${bestOf}`, value: bestOf }));
const SEEDING_LABELS: Record<Seeding, string> = { registration: 'ordre d’inscription', random: 'tirage au sort', stats: 'selon les stats (poules équilibrées)' };
const seedingFromCode = (code: string | undefined): Seeding => (code === 'r' ? 'random' : code === 'x' ? 'stats' : 'registration');

/** CSV + JSON files of a tournament, as Discord attachments. */
async function tournamentAttachments(context: AppContext, guildId: string, tournamentId: string, format: 'csv' | 'json' | 'both' = 'both'): Promise<AttachmentBuilder[]> {
  const snapshot = await tournamentSnapshot(context.db, guildId, tournamentId);
  const base = `${slugify(snapshot.tournament.name)}-${tournamentId.slice(0, 8)}`;
  const attachments: AttachmentBuilder[] = [];
  if (format !== 'json') attachments.push(new AttachmentBuilder(Buffer.from(snapshotToCsv(snapshot), 'utf8'), { name: `${base}.csv` }));
  if (format !== 'csv') attachments.push(new AttachmentBuilder(Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8'), { name: `${base}.json` }));
  return attachments;
}
const themeChoices = BRACKET_THEMES.map((tournament) => ({ name: tournament.label, value: tournament.id }));
const optionalColor = (raw: string | null, field: string): number | null | undefined => {
  if (raw === null) return undefined;
  if (/^(aucune|none|non|-)$/i.test(raw.trim())) return null;
  return parseColor(raw, field);
};

const data = new SlashCommandBuilder()
  .setName('tournament')
  .setDescription('Tournois et compétitions')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('create')
      .setDescription('Créer un tournoi (organisateurs)')
      .addStringOption((option) => option.setName('name').setDescription('Nom').setRequired(true).setMinLength(3).setMaxLength(60))
      .addStringOption((option) => option.setName('game').setDescription('Jeu').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('format').setDescription('Format').setRequired(true).addChoices(...formatChoices))
      .addIntegerOption((option) => option.setName('max_teams').setDescription('Nombre maximal d’équipes').setRequired(true).setMinValue(2).setMaxValue(128))
      .addStringOption((option) => option.setName('starts_at').setDescription('Début : JJ/MM/AAAA HH:MM (heure du serveur)'))
      .addIntegerOption((option) => option.setName('best_of').setDescription('Format des matchs').addChoices(...bestOfChoices))
      .addIntegerOption((option) => option.setName('final_best_of').setDescription('Format de la finale').addChoices(...bestOfChoices))
      .addIntegerOption((option) => option.setName('min_roster').setDescription('Effectif minimum par équipe').setMinValue(1).setMaxValue(20))
      .addStringOption((option) => option.setName('description').setDescription('Description').setMaxLength(1000))
      .addStringOption((option) => option.setName('requirements').setDescription('Conditions de participation').setMaxLength(500))
      .addIntegerOption((option) => option.setName('swiss_rounds').setDescription('Suisse : nombre de rondes (défaut : log2 des équipes)').setMinValue(1).setMaxValue(15))
      .addIntegerOption((option) => option.setName('groups').setDescription('Groupes : nombre de groupes').setMinValue(1).setMaxValue(16))
      .addIntegerOption((option) => option.setName('advance_per_group').setDescription('Groupes + Playoffs : qualifiés par groupe').setMinValue(1).setMaxValue(8))
      .addAttachmentOption((option) => option.setName('logo').setDescription('Logo du tournoi'))
      .addAttachmentOption((option) => option.setName('banner').setDescription('Bannière du tournoi'))
      .addStringOption((option) => option.setName('bracket_theme').setDescription('Thème de couleur du bracket').addChoices(...themeChoices))
      .addStringOption((option) => option.setName('bracket_color').setDescription('Couleur perso du bracket, ex. #ff2d95 (remplace celle du thème)').setMaxLength(7))
      .addBooleanOption((option) => option.setName('bracket_neon').setDescription('Effet néon sur le bracket (oui par défaut)'))
      .addAttachmentOption((option) => option.setName('bracket_background').setDescription('Image de fond du bracket')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('list')
      .setDescription('Lister les tournois')
      .addStringOption((option) =>
        option
          .setName('status')
          .setDescription('Filtrer')
          .addChoices({ name: 'Actifs', value: 'active' }, { name: 'Terminés', value: 'completed' }, { name: 'Tous', value: 'all' }),
      ),
  )
  .addSubcommand((subcommand) => subcommand.setName('info').setDescription('Fiche d’un tournoi').addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('register')
      .setDescription('Inscrire ton équipe')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('withdraw')
      .setDescription('Retirer ton équipe (avant le début)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) => subcommand.setName('entries').setDescription('Valider les inscriptions (organisateurs)').addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('start')
      .setDescription('Lancer le tournoi et générer le bracket (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) =>
        option.setName('seeding').setDescription('Têtes de série').addChoices({ name: 'Ordre d’inscription', value: 'registration' }, { name: 'Tirage au sort', value: 'random' }, { name: 'Selon les stats (poules équilibrées)', value: 'stats' }),
      ),
  )
  .addSubcommand((subcommand) => subcommand.setName('bracket').setDescription('Bracket / classement').addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) => subcommand.setName('matches').setDescription('Matchs à jouer').addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('result')
      .setDescription('Déclarer un score (capitaines / organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addIntegerOption((option) => option.setName('score1').setDescription('Score de l’équipe 1 (à gauche)').setRequired(true).setMinValue(0).setMaxValue(99))
      .addIntegerOption((option) => option.setName('score2').setDescription('Score de l’équipe 2 (à droite)').setRequired(true).setMinValue(0).setMaxValue(99)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('forfeit')
      .setDescription('Déclarer un forfait')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('match').setDescription('Match').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('team').setDescription('Équipe forfait').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) => subcommand.setName('standings').setDescription('Classement du tournoi').addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)))
  .addSubcommand((subcommand) =>
    subcommand
      .setName('disqualify')
      .setDescription('Disqualifier une équipe (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('team').setDescription('Équipe').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('live')
      .setDescription('Panneau live : ajouter les équipes, lancer, cliquer sur les vainqueurs (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('style')
      .setDescription('Personnaliser le bracket : thème, couleur, néon, fond, logo (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('theme').setDescription('Thème de couleur').addChoices(...themeChoices))
      .addStringOption((option) => option.setName('color').setDescription('Couleur perso, ex. #ff2d95 ; « aucune » pour revenir au thème').setMaxLength(7))
      .addBooleanOption((option) => option.setName('neon').setDescription('Effet néon'))
      .addAttachmentOption((option) => option.setName('background').setDescription('Nouvelle image de fond'))
      .addBooleanOption((option) => option.setName('remove_background').setDescription('Retirer l’image de fond'))
      .addAttachmentOption((option) => option.setName('logo').setDescription('Logo du tournoi (affiché sur le bracket)')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('display')
      .setDescription('Affichage complet d’un tournoi (par nom ou ID)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi (nom ou ID à 8 caractères)').setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('export')
      .setDescription('Télécharger le tournoi en CSV et/ou JSON')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('format').setDescription('Format').addChoices({ name: 'CSV + JSON', value: 'both' }, { name: 'CSV (Excel)', value: 'csv' }, { name: 'JSON', value: 'json' })),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('import')
      .setDescription('Reprendre un tournoi depuis un fichier CSV ou JSON (organisateurs)')
      .addAttachmentOption((option) => option.setName('file').setDescription('Fichier .csv ou .json (export Clutchify)').setRequired(true)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('mvp-vote')
      .setDescription('Lancer un vote de la communauté pour le MVP (organisateurs)')
      .addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName('match').setDescription('Un match précis (sinon : MVP du tournoi)').setAutocomplete(true))
      .addIntegerOption((option) => option.setName('hours').setDescription('Durée du vote en heures (24 par défaut)').setMinValue(1).setMaxValue(168)),
  )
  .addSubcommand((subcommand) => subcommand.setName('cancel').setDescription('Annuler le tournoi (organisateurs)').addStringOption((option) => option.setName('tournament').setDescription('Tournoi').setRequired(true).setAutocomplete(true)));

function entriesView(tournament: Tournament, pending: EntryWithTeam[]) {
  const shown = pending.slice(0, 5);
  const embed = brandEmbed()
    .setTitle(`📝 Inscriptions en attente — ${tournament.name}`)
    .setDescription(shown.length ? shown.map((entry) => `• **${entry.team.name}** (par <@${entry.registeredBy}>)`).join('\n') + (pending.length > 5 ? `\n… et ${pending.length - 5} autre(s)` : '') : '_Aucune inscription en attente._');
  const rows = shown.map((entry) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(customId('tn', 'eok', entry.id)).setLabel(`Valider ${entry.team.name}`.slice(0, 80)).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(customId('tn', 'eno', entry.id)).setLabel('Refuser').setStyle(ButtonStyle.Danger),
    ),
  );
  return { embeds: [embed], components: rows };
}

export function reportButtons(match: Match) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId('mt', 'ok', match.id)).setLabel('Confirmer le score').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(customId('mt', 'no', match.id)).setLabel('Contester').setEmoji('⚠️').setStyle(ButtonStyle.Danger),
  );
}

async function notifyPendingEntry(context: AppContext, guildSettings: Guild, tournament: Tournament, entry: EntryWithTeam) {
  await logToGuild(context, guildSettings, {
    embeds: [infoEmbed('📝 Nouvelle inscription', `**${entry.team.name}** demande à participer à **${tournament.name}** (par <@${entry.registeredBy}>).`)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(customId('tn', 'eok', entry.id)).setLabel('Valider').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(customId('tn', 'eno', entry.id)).setLabel('Refuser').setStyle(ButtonStyle.Danger),
      ),
    ],
  });
}

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  const loadTournament = async () => findTournament(context.db, actor.guildId, interaction.options.getString('tournament', true));
  switch (subcommandName) {
    case 'create': {
      if (!isOrganizer(actor)) throw new UserError('Seuls les organisateurs peuvent créer des tournois.');
      const startsRaw = interaction.options.getString('starts_at');
      const startsAt = startsRaw ? parseUserDate(startsRaw, guild.timezone) : null;
      const logo = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('logo'), 'tournament_logo', interaction.user.id);
      const banner = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('banner'), 'tournament_banner', interaction.user.id);
      const tournament = await createTournament(context.db, actor, {
        name: interaction.options.getString('name', true),
        game: interaction.options.getString('game', true),
        format: interaction.options.getString('format', true) as TournamentFormat,
        maxTeams: interaction.options.getInteger('max_teams', true),
        startsAt,
        bestOf: interaction.options.getInteger('best_of') ?? 1,
        finalBestOf: interaction.options.getInteger('final_best_of'),
        minRosterSize: interaction.options.getInteger('min_roster') ?? 1,
        description: interaction.options.getString('description'),
        requirements: interaction.options.getString('requirements'),
        swissRounds: interaction.options.getInteger('swiss_rounds'),
        groupCount: interaction.options.getInteger('groups'),
        advancePerGroup: interaction.options.getInteger('advance_per_group'),
        logoMediaId: logo,
        bannerMediaId: banner,
        bracketTheme: interaction.options.getString('bracket_theme'),
        bracketColor: optionalColor(interaction.options.getString('bracket_color'), 'Couleur du bracket') ?? null,
        bracketNeon: interaction.options.getBoolean('bracket_neon'),
        bracketBgMediaId: await saveAttachment(context, actor.guildId, interaction.options.getAttachment('bracket_background'), 'bracket_background', interaction.user.id),
      });
      const info = await buildTournamentInfo(context, tournament);
      await reply(interaction, { content: `🎉 Tournoi créé, inscriptions ouvertes ! Lance-le avec \`/tournament start\` quand les équipes sont validées.`, ...info, components: [tournamentButtons(tournament)] });
      await trackInfoMessage(context, tournament, await interaction.fetchReply());
      return;
    }
    case 'list': {
      const filter = interaction.options.getString('status') ?? 'active';
      const list = await listTournaments(context.db, actor.guildId, filter === 'active' ? ['registration', 'ongoing'] : filter === 'completed' ? ['completed', 'cancelled'] : undefined);
      await reply(interaction, { embeds: [infoEmbed('🏆 Tournois', list.length ? list.map((tournament) => `• **${tournament.name}** · ${tournament.game} · ${FORMAT_LABELS[tournament.format]} · ${STATUS_LABELS[tournament.status]}`).join('\n') : '_Aucun tournoi._')] });
      return;
    }
    case 'info': {
      const tournament = await loadTournament();
      await reply(interaction, { ...(await buildTournamentInfo(context, tournament)), components: [tournamentButtons(tournament)] });
      await trackInfoMessage(context, tournament, await interaction.fetchReply());
      return;
    }
    case 'register': {
      const tournament = await loadTournament();
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const entry = await registerTeam(context.db, actor, tournament.id, team.id);
      await tournamentChanged(context, actor.guildId, tournament.id);
      if (entry.status === 'pending') await notifyPendingEntry(context, guild, tournament, entry);
      await reply(interaction, { embeds: [successEmbed('Inscription enregistrée', entry.status === 'approved' ? `**${team.name}** est inscrite à **${tournament.name}**.` : `**${team.name}** est inscrite à **${tournament.name}** — en attente de validation par un organisateur.`)] });
      return;
    }
    case 'withdraw': {
      const tournament = await loadTournament();
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      await withdrawTeam(context.db, actor, tournament.id, team.id);
      await tournamentChanged(context, actor.guildId, tournament.id);
      await reply(interaction, { embeds: [successEmbed('Inscription retirée', `**${team.name}** ne participe plus à **${tournament.name}**.`)] });
      return;
    }
    case 'entries': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const tournament = await loadTournament();
      await reply(interaction, entriesView(tournament, await listEntries(context.db, tournament.id, ['pending'])));
      return;
    }
    case 'start': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const tournament = await loadTournament();
      const approved = await listEntries(context.db, tournament.id, ['approved']);
      const pending = await listEntries(context.db, tournament.id, ['pending']);
      const seeding = interaction.options.getString('seeding') ?? 'registration';
      await reply(interaction, {
        embeds: [
          warningEmbed(
            `Lancer ${tournament.name} ?`,
            `**${approved.length}** équipe(s) validée(s) · format ${FORMAT_LABELS[tournament.format]} · têtes de série : ${SEEDING_LABELS[seeding as Seeding] ?? 'ordre d’inscription'}.${pending.length ? `\n⚠️ ${pending.length} inscription(s) en attente seront refusées.` : ''}\n\nLe bracket sera généré et les inscriptions fermées. Cette action est **irréversible**.`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(customId('tn', 'start', tournament.id, seeding === 'random' ? 'r' : seeding === 'stats' ? 'x' : 's')).setLabel('Lancer le tournoi').setEmoji('🚀').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(customId('tn', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    case 'display': {
      const tournament = await loadTournament();
      await reply(interaction, await buildTournamentDisplay(context, tournament));
      return;
    }
    case 'export': {
      const tournament = await loadTournament();
      const format = (interaction.options.getString('format') ?? 'both') as 'csv' | 'json' | 'both';
      await reply(interaction, {
        embeds: [infoEmbed(`📥 Export — ${tournament.name}`, 'Le CSV s’ouvre dans Excel (une ligne par match). Le JSON contient tout le tournoi et peut être réimporté avec `/tournament import`.')],
        files: await tournamentAttachments(context, actor.guildId, tournament.id, format),
      });
      return;
    }
    case 'import': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const attachment = interaction.options.getAttachment('file', true);
      const snapshot = parseTournamentFile(await readAttachmentText(attachment), attachment.name);
      const result = await importTournament(context.db, actor, snapshot);
      await writeTournamentFiles(context, actor.guildId, result.tournament.id).catch(() => null);
      const info = await buildTournamentInfo(context, result.tournament);
      await reply(interaction, {
        content: `📂 Tournoi **${result.tournament.name}** importé : ${result.matches} match(s)${result.createdTeams.length ? `, équipe(s) créée(s) : ${result.createdTeams.join(', ')}` : ''}. ${result.tournament.status === 'ongoing' ? 'Il reprend là où il s’était arrêté : continue avec `/tournament live`.' : ''}`,
        ...info,
        components: [tournamentButtons(result.tournament)],
      });
      await trackInfoMessage(context, result.tournament, await interaction.fetchReply());
      return;
    }
    case 'mvp-vote': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const tournament = await loadTournament();
      const matchId = interaction.options.getString('match');
      if (matchId) {
        const match = await getMatch(context.db, actor.guildId, matchId);
        if (match.tournamentId !== tournament.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
      }
      const poll = await openMvpPoll(context.db, actor, { tournamentId: tournament.id, matchId, hours: interaction.options.getInteger('hours') ?? 24 });
      await reply(interaction, await buildPollMessage(context, poll));
      const replyMessage = await interaction.fetchReply();
      await setPollMessage(context.db, poll.id, replyMessage.channelId, replyMessage.id);
      return;
    }
    case 'style': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const current = await loadTournament();
      const color = optionalColor(interaction.options.getString('color'), 'Couleur');
      const backgroundMediaId = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('background'), 'bracket_background', interaction.user.id);
      const logo = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('logo'), 'tournament_logo', interaction.user.id);
      const tournament = await updateBracketStyle(context.db, actor, current.id, {
        theme: interaction.options.getString('theme'),
        color,
        neon: interaction.options.getBoolean('neon'),
        backgroundMediaId: backgroundMediaId ?? (interaction.options.getBoolean('remove_background') ? null : undefined),
        logoMediaId: logo,
      });
      const theme = bracketTheme(tournament.bracketTheme);
      const lines = [
        `Thème : **${theme.label}**${tournament.bracketColor !== null ? ` · couleur perso \`${colorToHex(tournament.bracketColor)}\`` : ''}`,
        `Néon : **${tournament.bracketNeon ? 'activé' : 'désactivé'}** · Fond : **${tournament.bracketBgMediaId ? 'image perso' : 'dégradé du thème'}**`,
        'Les logos des équipes s’affichent automatiquement (`/team edit`), et le champion reçoit sa couronne à la fin.',
      ];
      const preview = await buildBracketPreview(context, tournament);
      const embed = brandEmbed(tournament.bracketColor ?? parseColor(theme.accent)).setTitle(`🎨 Style du bracket — ${tournament.name}`).setDescription(lines.join('\n'));
      if (preview) embed.setImage('attachment://bracket.png');
      else embed.setFooter({ text: 'Ce format se joue en classement : le style s’applique aux playoffs éventuels.' });
      await reply(interaction, { embeds: [embed], files: preview ? [preview] : [] });
      await tournamentChanged(context, actor.guildId, tournament.id);
      return;
    }
    case 'live': {
      if (!isOrganizer(actor)) throw new UserError('Le panneau live est réservé aux organisateurs.');
      await reply(interaction, await buildLivePanel(context, await loadTournament()));
      return;
    }
    case 'bracket':
    case 'standings': {
      const tournament = await loadTournament();
      await reply(interaction, await buildBracketView(context, tournament));
      return;
    }
    case 'matches': {
      const tournament = await loadTournament();
      const openMatches = (await listMatches(context.db, tournament.id)).filter((match) => match.status === 'ready' || match.status === 'reported');
      const names = await teamNames(context.db, openMatches.flatMap((match) => [match.team1Id, match.team2Id]));
      await reply(interaction, { embeds: [infoEmbed(`🎮 Matchs à jouer — ${tournament.name}`, openMatches.length ? openMatches.map((match) => matchLine(match, names)).join('\n') : '_Aucun match en attente._')] });
      return;
    }
    case 'result': {
      const tournament = await loadTournament();
      const matchId = interaction.options.getString('match', true);
      const match = await getMatch(context.db, actor.guildId, matchId);
      if (match.tournamentId !== tournament.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
      const result = await reportResult(context.db, actor, match.id, interaction.options.getInteger('score1', true), interaction.options.getInteger('score2', true));
      const names = await teamNames(context.db, [match.team1Id, match.team2Id]);
      if (result.status === 'validated') {
        await reply(interaction, { embeds: [successEmbed('Résultat validé', matchLine(result.progress.match, names))] });
        await announceProgress(context, guild, await requireTournament(context.db, actor.guildId, tournament.id), result.progress);
      } else if (result.status === 'reported') {
        const opponentTeam = result.match.reportedByTeamId === match.team1Id ? match.team2Id : match.team1Id;
        await reply(interaction, { embeds: [successEmbed('Score déclaré', `${matchLine(result.match, names)}\nL’équipe adverse doit confirmer.`)] });
        await interaction.followUp({
          content: `📝 Score déclaré par <@${interaction.user.id}> pour **${tournament.name}**. Capitaine de **${names.get(opponentTeam!)?.name ?? 'l’adversaire'}**, confirme ou conteste :`,
          embeds: [brandEmbed().setDescription(matchLine(result.match, names))],
          components: [reportButtons(result.match)],
        });
      } else {
        await reply(interaction, { embeds: [warningEmbed('Scores contradictoires', `Ton score ne correspond pas à celui déclaré par l’adversaire (${result.match.reportedScore1} – ${result.match.reportedScore2}). Un organisateur doit trancher avec \`/tournament result\`.`)] });
        await logToGuild(context, guild, { embeds: [warningEmbed('Litige de score', `Match #${match.number} de **${tournament.name}** : déclarations contradictoires. Validez le bon score avec \`/tournament result\`.`)] });
      }
      return;
    }
    case 'forfeit': {
      const tournament = await loadTournament();
      const match = await getMatch(context.db, actor.guildId, interaction.options.getString('match', true));
      if (match.tournamentId !== tournament.id) throw new UserError('Ce match n’appartient pas à ce tournoi.');
      const team = await findTeam(context.db, actor.guildId, interaction.options.getString('team', true));
      const progress = await declareForfeit(context.db, actor, match.id, team.id);
      await reply(interaction, { embeds: [successEmbed('Forfait enregistré', `**${team.name}** déclare forfait pour le match #${match.number}.`)] });
      await announceProgress(context, guild, await requireTournament(context.db, actor.guildId, tournament.id), progress);
      return;
    }
    case 'disqualify':
    case 'cancel': {
      if (!isOrganizer(actor)) throw new UserError('Réservé aux organisateurs.');
      const tournament = await loadTournament();
      const team = subcommandName === 'disqualify' ? await findTeam(context.db, actor.guildId, interaction.options.getString('team', true)) : null;
      await reply(interaction, {
        embeds: [
          warningEmbed(
            team ? `Disqualifier ${team.name} ?` : `Annuler ${tournament.name} ?`,
            team ? `Tous les matchs restants de **${team.name}** seront perdus par forfait. Action **irréversible**.` : 'Les matchs non joués seront annulés. Les résultats déjà validés restent dans les statistiques. Action **irréversible**.',
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(team ? customId('tn', 'dq', tournament.id, team.id) : customId('tn', 'cancel', tournament.id)).setLabel('Confirmer').setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(customId('tn', 'abort')).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
  }
}

export const tournamentCommand: SlashCommand = {
  data,
  defer: (interaction) => (['info', 'list', 'live', 'style', 'display', 'mvp-vote', 'import', 'bracket', 'standings', 'matches', 'create', 'result', 'forfeit'].includes(interaction.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (interaction) => ['bracket', 'standings', 'live', 'style', 'display', 'export', 'import'].includes(interaction.options.getSubcommand()),
  execute,
};

export const tournamentComponents: ComponentHandler = {
  prefix: 'tn',
  async handle(context, interaction, action, args) {
    const { actor, guild } = await actorFrom(context, interaction);
    switch (action) {
      case 'teams': {
        const tournament = await requireTournament(context.db, actor.guildId, args[0]!);
        const entries = await listEntries(context.db, tournament.id, ['approved', 'pending', 'disqualified']);
        const icon = { approved: '✅', pending: '⏳', disqualified: '⛔' } as Record<string, string>;
        await reply(interaction, { ephemeral: true, embeds: [infoEmbed(`🛡️ Équipes — ${tournament.name}`, entries.length ? entries.map((entry) => `${icon[entry.status] ?? ''} **${entry.team.name}**${entry.seed ? ` (tête de série ${entry.seed})` : ''}`).join('\n') : '_Aucune équipe inscrite._')] });
        return;
      }
      case 'export': {
        await reply(interaction, { ephemeral: true, content: '📥 Fichiers du tournoi :', files: await tournamentAttachments(context, actor.guildId, args[0]!) });
        return;
      }
      case 'mvp': {
        // A vote is open: show it to whoever clicked (they can vote right here).
        const current = await latestTournamentPoll(context.db, args[0]!);
        if (current && current.status === 'open' && current.closesAt.getTime() > Date.now()) {
          await reply(interaction, { ephemeral: true, ...(await buildPollMessage(context, current)) });
          return;
        }
        // No vote yet: an organizer opens one (24 h) and posts it in this channel.
        if (!isOrganizer(actor)) throw new UserError('Aucun vote MVP en cours pour ce tournoi. Un organisateur peut en lancer un avec ce bouton.');
        const poll = await openMvpPoll(context.db, actor, { tournamentId: args[0]!, hours: 24 });
        await reply(interaction, await buildPollMessage(context, poll));
        const replyMessage = await interaction.fetchReply();
        await setPollMessage(context.db, poll.id, replyMessage.channelId, replyMessage.id);
        return;
      }
      case 'bracket': {
        if (!interaction.isButton()) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await reply(interaction, await buildBracketView(context, await requireTournament(context.db, actor.guildId, args[0]!)));
        return;
      }
      case 'reg': {
        const tournament = await requireTournament(context.db, actor.guildId, args[0]!);
        const teams = (await manageableTeams(context.db, actor)).filter((team) => team.game.toLowerCase() === tournament.game.toLowerCase());
        if (teams.length === 0) throw new UserError(`Tu ne gères aucune équipe ${tournament.game} (capitaine ou manager requis).`);
        if (teams.length === 1) {
          const entry = await registerTeam(context.db, actor, tournament.id, teams[0]!.id);
          await tournamentChanged(context, actor.guildId, tournament.id);
          if (entry.status === 'pending') await notifyPendingEntry(context, guild, tournament, entry);
          await reply(interaction, { ephemeral: true, embeds: [successEmbed('Inscription enregistrée', `**${teams[0]!.name}** → **${tournament.name}**${entry.status === 'pending' ? ' (en attente de validation)' : ''}.`)] });
          return;
        }
        await reply(interaction, {
          ephemeral: true,
          content: 'Quelle équipe inscrire ?',
          components: [
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId(customId('tn', 'regsel', tournament.id))
                .setPlaceholder('Choisis une équipe')
                .addOptions(teams.slice(0, 25).map((team) => ({ label: team.name.slice(0, 100), value: team.id }))),
            ),
          ],
        });
        return;
      }
      case 'regsel': {
        if (!interaction.isStringSelectMenu()) return;
        const tournament = await requireTournament(context.db, actor.guildId, args[0]!);
        const team = await requireTeam(context.db, actor.guildId, interaction.values[0]!);
        const entry = await registerTeam(context.db, actor, tournament.id, team.id);
        await tournamentChanged(context, actor.guildId, tournament.id);
        if (entry.status === 'pending') await notifyPendingEntry(context, guild, tournament, entry);
        await interaction.update({ content: '', embeds: [successEmbed('Inscription enregistrée', `**${team.name}** → **${tournament.name}**${entry.status === 'pending' ? ' (en attente de validation)' : ''}.`)], components: [] });
        return;
      }
      case 'eok':
      case 'eno': {
        if (!interaction.isButton()) return;
        const entry = await reviewEntry(context.db, actor, Number(args[0]), action === 'eok');
        await tournamentChanged(context, actor.guildId, entry.tournamentId);
        await interaction.update({
          embeds: [action === 'eok' ? successEmbed('Inscription validée', `**${entry.team.name}** participe au tournoi (validée par <@${interaction.user.id}>).`) : infoEmbed('Inscription refusée', `**${entry.team.name}** a été refusée par <@${interaction.user.id}>.`)],
          components: [],
        });
        return;
      }
      case 'start': {
        if (!interaction.isButton()) return;
        await interaction.deferUpdate();
        const result = await startTournament(context.db, actor, args[0]!, seedingFromCode(args[1]));
        await tournamentChanged(context, actor.guildId, result.tournament.id);
        await interaction.editReply({ embeds: [successEmbed('Tournoi lancé !', `${result.matches.length} match(s) généré(s).`)], components: [] });
        const view = await buildBracketView(context, result.tournament);
        const ready = result.matches.filter((match) => match.status === 'ready');
        const names = await teamNames(context.db, ready.flatMap((match) => [match.team1Id, match.team2Id]));
        await announce(context, guild, {
          content: `🚀 **${result.tournament.name}** commence ! Capitaines, déclarez vos scores avec \`/tournament result\`.`,
          ...view,
          embeds: [...view.embeds.slice(0, 1), brandEmbed().setTitle('🎮 Premiers matchs').setDescription(ready.map((match) => matchLine(match, names)).join('\n').slice(0, 4000) || '—')],
        });
        return;
      }
      case 'dq': {
        if (!interaction.isButton()) return;
        await interaction.deferUpdate();
        const tournament = await requireTournament(context.db, actor.guildId, args[0]!);
        const reports = await disqualifyTeam(context.db, actor, tournament.id, args[1]!);
        const team = await requireTeam(context.db, actor.guildId, args[1]!).catch(() => null);
        await interaction.editReply({ embeds: [successEmbed('Équipe disqualifiée', `**${team?.name ?? 'L’équipe'}** est disqualifiée de **${tournament.name}**.`)], components: [] });
        const fresh = await requireTournament(context.db, actor.guildId, tournament.id);
        for (const report of reports) await announceProgress(context, guild, fresh, report);
        return;
      }
      case 'cancel': {
        if (!interaction.isButton()) return;
        const tournament = await cancelTournament(context.db, actor, args[0]!);
        await tournamentChanged(context, actor.guildId, tournament.id);
        await interaction.update({ embeds: [successEmbed('Tournoi annulé', `**${tournament.name}** a été annulé.`)], components: [] });
        return;
      }
      case 'abort': {
        if (interaction.isButton()) await interaction.update({ embeds: [infoEmbed('Action annulée')], components: [] });
        return;
      }
    }
  },
};

/** Confirm / contest buttons posted after a captain reports a score. */
export const matchReportComponents: ComponentHandler = {
  prefix: 'mt',
  async handle(context, interaction, action, args) {
    if (!interaction.isButton()) return;
    const { actor, guild } = await actorFrom(context, interaction);
    const match = await getMatch(context.db, actor.guildId, args[0]!);
    const names = await teamNames(context.db, [match.team1Id, match.team2Id]);
    if (action === 'ok') {
      const progress = await confirmResult(context.db, actor, match.id);
      await interaction.update({ content: `✅ Score confirmé par <@${interaction.user.id}>.`, embeds: [brandEmbed().setDescription(matchLine(progress.match, names))], components: [], allowedMentions: { parse: [] } });
      const tournament = match.tournamentId ? await requireTournament(context.db, actor.guildId, match.tournamentId) : null;
      await announceProgress(context, guild, tournament, progress);
    } else if (action === 'no') {
      const back = await disputeResult(context.db, actor, match.id);
      await interaction.update({ content: `⚠️ Score contesté par <@${interaction.user.id}>. Un organisateur doit valider le bon résultat.`, embeds: [brandEmbed().setDescription(matchLine(back, names))], components: [], allowedMentions: { parse: [] } });
      await logToGuild(context, guild, { embeds: [warningEmbed('Score contesté', `Match #${match.number} : le score déclaré a été contesté par <@${interaction.user.id}>. Validez le résultat avec \`/tournament result\`.`)] });
    }
  },
};

/** Live panel (`/tournament live`): organizers add teams, start, and click the winner of each match. */
export const liveComponents: ComponentHandler = {
  prefix: 'lv',
  async handle(context, interaction, action, args) {
    if (interaction.isModalSubmit()) return;
    const { actor, guild } = await actorFrom(context, interaction);
    if (!isOrganizer(actor)) throw new PermissionError('Seuls les organisateurs utilisent le panneau live.');
    const refresh = async (tournamentId: string) => {
      const tournament = await requireTournament(context.db, actor.guildId, tournamentId);
      await interaction.editReply({ ...(await buildLivePanel(context, tournament)), attachments: [] });
    };
    switch (action) {
      case 'ref': {
        await interaction.deferUpdate();
        await refresh(args[0]!);
        return;
      }
      case 'add':
      case 'rm': {
        if (!interaction.isStringSelectMenu()) return;
        await interaction.deferUpdate();
        const errors: string[] = [];
        for (const teamId of interaction.values) {
          try {
            if (action === 'add') await registerTeam(context.db, actor, args[0]!, teamId);
            else await withdrawTeam(context.db, actor, args[0]!, teamId);
          } catch (error) {
            if (!isAppError(error)) throw error;
            const team = await requireTeam(context.db, actor.guildId, teamId).catch(() => null);
            errors.push(`**${team?.name ?? 'Équipe'}** : ${error.message}`);
          }
        }
        await refresh(args[0]!);
        await tournamentChanged(context, actor.guildId, args[0]!);
        if (errors.length) await interaction.followUp({ flags: MessageFlags.Ephemeral, embeds: [warningEmbed(action === 'add' ? 'Équipe(s) non ajoutée(s)' : 'Équipe(s) non retirée(s)', errors.join('\n').slice(0, 4000))] });
        return;
      }
      case 'go': {
        if (!interaction.isButton()) return;
        await interaction.deferUpdate();
        const result = await startTournament(context.db, actor, args[0]!, seedingFromCode(args[1]));
        await tournamentChanged(context, actor.guildId, result.tournament.id);
        await interaction.editReply({ ...(await buildLivePanel(context, result.tournament)), attachments: [] });
        return;
      }
      case 'w': {
        if (!interaction.isButton()) return;
        const [matchId, slot, panelMessageId] = args;
        await interaction.deferUpdate();
        const progress = await setMatchWinner(context.db, actor, matchId!, slot === '2' ? 2 : 1);
        if (!progress.match.tournamentId) return;
        const tournament = await requireTournament(context.db, actor.guildId, progress.match.tournamentId);
        const panel = await buildLivePanel(context, tournament);
        if (panelMessageId) {
          // Correction prompt (ephemeral): close it, then refresh the panel message itself.
          const names = await teamNames(context.db, [progress.match.winnerId]);
          await interaction.editReply({ content: `✅ Corrigé : **${names.get(progress.match.winnerId!)?.name ?? '?'}** gagne le match #${progress.match.number}.`, embeds: [], components: [] });
          if (interaction.channel && 'messages' in interaction.channel) {
            await interaction.channel.messages.edit(panelMessageId, { ...panel, attachments: [] }).catch((error: unknown) => context.logger.warn({ err: error }, 'live panel refresh failed'));
          }
        } else {
          await interaction.editReply({ ...panel, attachments: [] });
        }
        // announceProgress also refreshes the card and files; otherwise do it directly.
        if (progress.completed) await announceProgress(context, guild, tournament, progress);
        else await tournamentChanged(context, actor.guildId, tournament.id);
        return;
      }
      case 'fix': {
        if (!interaction.isStringSelectMenu()) return;
        const match = await getMatch(context.db, actor.guildId, interaction.values[0]!);
        const names = await teamNames(context.db, [match.team1Id, match.team2Id]);
        await interaction.reply({
          flags: MessageFlags.Ephemeral,
          content: `✏️ Qui a vraiment gagné le match #${match.number} ? (actuellement : **${names.get(match.winnerId!)?.name ?? '?'}**)`,
          components: [winnerButtons(match, names, interaction.message.id)],
        });
        return;
      }
    }
  },
};

/** MVP vote: members pick a nominee; organizers can close early (otherwise the scheduler closes on time). */
export const mvpComponents: ComponentHandler = {
  prefix: 'mv',
  async handle(context, interaction, action, args) {
    if (!interaction.guildId) return;
    if (action === 'v') {
      if (!interaction.isStringSelectMenu()) return;
      const player = await castVote(context.db, interaction.guildId, args[0]!, interaction.user.id, interaction.values[0]!);
      await interaction.reply({ flags: MessageFlags.Ephemeral, content: `✅ Ton vote pour **${player.competitiveName}** est enregistré. Tu peux le changer jusqu’à la fin du vote.` });
      // Refresh the vote count on the public message.
      await interaction.message.edit(await buildPollMessage(context, await getPoll(context.db, interaction.guildId, args[0]!))).catch(() => null);
      return;
    }
    if (action === 'close') {
      if (!interaction.isButton()) return;
      const { actor, guild } = await actorFrom(context, interaction);
      await interaction.deferUpdate();
      const result = await closeMvpPoll(context.db, actor, actor.guildId, args[0]!);
      await interaction.editReply(await buildPollMessage(context, result.poll));
      await announceMvp(context, guild, result);
    }
  },
};
