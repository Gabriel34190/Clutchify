import { SlashCommandBuilder, type ChatInputCommandInteraction, InteractionContextType } from 'discord.js';
import { CARD_TEMPLATE_IDS, CARD_TEMPLATES } from '../../cards/templates.js';
import { UserError } from '../../lib/errors.js';
import { periodStart, type Period } from '../../lib/time.js';
import { optionalText } from '../../lib/validation.js';
import { isOrganizer } from '../../services/permissions.js';
import { registerPlayer, requirePlayerByUser, setPlayerRating, updatePlayer, type PlayerProfileInput } from '../../services/players.js';
import { playerStats } from '../../services/stats.js';
import { findTeam, transferPlayer } from '../../services/teams.js';
import { findTournament } from '../../services/tournaments.js';
import { actorFrom } from '../actor.js';
import type { AppContext } from '../context.js';
import { saveAttachment, syncMemberRoles } from '../discord.js';
import { reply } from '../respond.js';
import type { SlashCommand } from '../types.js';
import { brandEmbed, field, pngAttachment, successEmbed, winRate } from '../ui/embeds.js';
import { cardShareRow } from '../views/cardShare.js';
import { buildPlayerHistory, buildPlayerProfile, renderPlayerCardFor } from '../views/playerView.js';

export const PERIOD_CHOICES = [
  { name: 'Depuis toujours', value: 'all' },
  { name: '7 derniers jours', value: '7d' },
  { name: '30 derniers jours', value: '30d' },
  { name: '90 derniers jours', value: '90d' },
  { name: '12 derniers mois', value: '365d' },
];

const templateChoices = CARD_TEMPLATE_IDS.map((id) => ({ name: CARD_TEMPLATES[id].label, value: id }));

const data = new SlashCommandBuilder()
  .setName('player')
  .setDescription('Profils joueurs')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('register')
      .setDescription('Créer ou mettre à jour ton profil joueur')
      .addStringOption((option) => option.setName('name').setDescription('Pseudo compétitif').setRequired(true).setMinLength(2).setMaxLength(32))
      .addStringOption((option) => option.setName('game').setDescription('Jeu principal').setAutocomplete(true).setMaxLength(40))
      .addStringOption((option) => option.setName('position').setDescription('Poste / rôle en jeu').setMaxLength(32))
      .addStringOption((option) => option.setName('nationality').setDescription('Code pays à 2 lettres (facultatif)').setMinLength(2).setMaxLength(2))
      .addIntegerOption((option) => option.setName('number').setDescription('Numéro de joueur (0-99)').setMinValue(0).setMaxValue(99))
      .addStringOption((option) => option.setName('bio').setDescription('Courte bio').setMaxLength(200))
      .addAttachmentOption((option) => option.setName('photo').setDescription('Photo pour ta carte (sinon ton avatar Discord)')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('profile')
      .setDescription('Afficher un profil')
      .addUserOption((option) => option.setName('user').setDescription('Joueur (par défaut : toi)')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('edit')
      .setDescription('Modifier un profil (le tien, ou n’importe lequel pour un organisateur)')
      .addUserOption((option) => option.setName('user').setDescription('Joueur (organisateurs)'))
      .addStringOption((option) => option.setName('name').setDescription('Pseudo compétitif').setMinLength(2).setMaxLength(32))
      .addStringOption((option) => option.setName('game').setDescription('Jeu principal (« - » pour retirer)').setAutocomplete(true).setMaxLength(40))
      .addStringOption((option) => option.setName('position').setDescription('Poste (« - » pour retirer)').setMaxLength(32))
      .addStringOption((option) => option.setName('nationality').setDescription('Code pays (« - » pour retirer)').setMaxLength(2))
      .addIntegerOption((option) => option.setName('number').setDescription('Numéro (-1 pour retirer)').setMinValue(-1).setMaxValue(99))
      .addStringOption((option) => option.setName('bio').setDescription('Bio (« - » pour retirer)').setMaxLength(200))
      .addAttachmentOption((option) => option.setName('photo').setDescription('Nouvelle photo'))
      .addBooleanOption((option) => option.setName('remove_photo').setDescription('Revenir à l’avatar Discord')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('card')
      .setDescription('Générer une Player Card')
      .addUserOption((option) => option.setName('user').setDescription('Joueur (par défaut : toi)'))
      .addStringOption((option) => option.setName('template').setDescription('Modèle').addChoices(...templateChoices))
      .addStringOption((option) => option.setName('edition').setDescription('Texte du bandeau (édition spéciale)').setMaxLength(24)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('stats')
      .setDescription('Statistiques détaillées')
      .addUserOption((option) => option.setName('user').setDescription('Joueur (par défaut : toi)'))
      .addStringOption((option) => option.setName('game').setDescription('Filtrer par jeu').setAutocomplete(true))
      .addStringOption((option) => option.setName('tournament').setDescription('Filtrer par tournoi').setAutocomplete(true))
      .addStringOption((option) => option.setName('period').setDescription('Période').addChoices(...PERIOD_CHOICES)),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('history')
      .setDescription('Parcours : transferts et titres')
      .addUserOption((option) => option.setName('user').setDescription('Joueur (par défaut : toi)')),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('transfer')
      .setDescription('Transférer un joueur vers une équipe (organisateurs)')
      .addUserOption((option) => option.setName('user').setDescription('Joueur').setRequired(true))
      .addStringOption((option) => option.setName('to').setDescription('Équipe d’arrivée').setRequired(true).setAutocomplete(true))
      .addStringOption((option) =>
        option.setName('role').setDescription('Rôle').addChoices({ name: 'Titulaire', value: 'player' }, { name: 'Remplaçant', value: 'substitute' }),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('rating')
      .setDescription('Attribuer la note générale affichée sur la carte (organisateurs)')
      .addUserOption((option) => option.setName('user').setDescription('Joueur').setRequired(true))
      .addIntegerOption((option) => option.setName('value').setDescription('Note 0-99 (-1 pour retirer)').setRequired(true).setMinValue(-1).setMaxValue(99)),
  );

const clear = (value: string | null) => (value === null ? undefined : value.trim() === '-' ? null : value);

async function execute(context: AppContext, interaction: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(context, interaction);
  const subcommandName = interaction.options.getSubcommand();
  const target = interaction.options.getUser('user') ?? interaction.user;
  const self = target.id === interaction.user.id;
  if (target.bot) throw new UserError('Les bots n’ont pas de profil joueur.');

  switch (subcommandName) {
    case 'register': {
      const photo = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('photo'), 'player_avatar', interaction.user.id);
      const player = await registerPlayer(context.db, actor, {
        competitiveName: interaction.options.getString('name', true),
        mainGame: interaction.options.getString('game'),
        position: interaction.options.getString('position'),
        nationality: interaction.options.getString('nationality'),
        jerseyNumber: interaction.options.getInteger('number'),
        bio: interaction.options.getString('bio'),
        ...(photo ? { avatarMediaId: photo } : {}),
      });
      const profile = await buildPlayerProfile(context, player, interaction.user);
      await reply(interaction, { content: '✅ Profil enregistré ! Génère ta carte avec `/player card`.', ...profile });
      return;
    }
    case 'profile': {
      const player = await requirePlayerByUser(context.db, actor.guildId, target.id, self);
      await reply(interaction, await buildPlayerProfile(context, player, target));
      return;
    }
    case 'edit': {
      const photo = await saveAttachment(context, actor.guildId, interaction.options.getAttachment('photo'), 'player_avatar', interaction.user.id);
      const jerseyNumber = interaction.options.getInteger('number');
      const patch: PlayerProfileInput = {
        competitiveName: interaction.options.getString('name') ?? undefined,
        mainGame: clear(interaction.options.getString('game')),
        position: clear(interaction.options.getString('position')),
        nationality: clear(interaction.options.getString('nationality')),
        jerseyNumber: jerseyNumber === null ? undefined : jerseyNumber < 0 ? null : jerseyNumber,
        bio: clear(interaction.options.getString('bio')),
      };
      if (photo) patch.avatarMediaId = photo;
      else if (interaction.options.getBoolean('remove_photo')) patch.avatarMediaId = null;
      const player = await updatePlayer(context.db, actor, target.id, patch);
      await reply(interaction, { content: '✅ Profil mis à jour.', ...(await buildPlayerProfile(context, player, target)) });
      return;
    }
    case 'card': {
      const player = await requirePlayerByUser(context.db, actor.guildId, target.id, self);
      const template = interaction.options.getString('template') ?? guild.defaultCardTemplate;
      const edition = optionalText(interaction.options.getString('edition'), 'Bandeau', 24);
      const png = await renderPlayerCardFor(context, player, target, template, edition);
      await reply(interaction, {
        content: `🃏 Player Card de **${player.competitiveName}** · ${CARD_TEMPLATES[template as keyof typeof CARD_TEMPLATES]?.label ?? template}. Télécharge l’image ou publie-la dans le salon.`,
        files: [pngAttachment(png, `card-${player.competitiveName}-${template}`)],
        components: edition ? [] : [cardShareRow('p', player.id, template)],
      });
      return;
    }
    case 'stats': {
      const player = await requirePlayerByUser(context.db, actor.guildId, target.id, self);
      const tournamentInput = interaction.options.getString('tournament');
      const tournament = tournamentInput ? await findTournament(context.db, actor.guildId, tournamentInput) : undefined;
      const period = (interaction.options.getString('period') ?? 'all') as Period;
      const game = interaction.options.getString('game') ?? undefined;
      const stats = await playerStats(context.db, actor.guildId, player.id, { game, tournamentId: tournament?.id, since: periodStart(period) });
      const filters = [game && `Jeu : ${game}`, tournament && `Tournoi : ${tournament.name}`, period !== 'all' && `Période : ${PERIOD_CHOICES.find((choice) => choice.value === period)?.name}`].filter(Boolean).join(' · ');
      const embed = brandEmbed()
        .setTitle(`📊 Statistiques — ${player.competitiveName}`)
        .setDescription(`${filters || 'Toutes compétitions confondues'}\n_Calculées uniquement à partir des résultats validés._`)
        .addFields(
          field('Matchs joués', stats.played),
          field('Victoires', stats.wins),
          field('Défaites', stats.losses),
          field('Win rate', winRate(stats.winRate)),
          field('Tournois disputés', stats.tournaments),
          field('Titres', stats.titles),
          field('Finales perdues', stats.finals),
          field('MVP', stats.mvps),
          field('Matchs comme capitaine', stats.captainPlayed ? `${stats.captainWins}V / ${stats.captainPlayed}` : '—'),
        );
      await reply(interaction, { embeds: [embed] });
      return;
    }
    case 'history': {
      const player = await requirePlayerByUser(context.db, actor.guildId, target.id, self);
      await reply(interaction, { embeds: [await buildPlayerHistory(context, player)] });
      return;
    }
    case 'transfer': {
      const to = await findTeam(context.db, actor.guildId, interaction.options.getString('to', true));
      const transfer = await transferPlayer(context.db, actor, target.id, to.id, (interaction.options.getString('role') ?? 'player') as 'player' | 'substitute');
      await syncMemberRoles(context, guild, [target.id]);
      await reply(interaction, { embeds: [successEmbed('Transfert validé', `🔁 **${transfer.player.competitiveName}** : ${transfer.from ? `**${transfer.from.name}**` : 'agent libre'} → **${transfer.to.name}**`)] });
      return;
    }
    case 'rating': {
      if (!isOrganizer(actor)) throw new UserError('Seuls les organisateurs attribuent une note générale.');
      const rating = interaction.options.getInteger('value', true);
      const player = await setPlayerRating(context.db, actor, target.id, rating < 0 ? null : rating);
      await reply(interaction, { embeds: [successEmbed('Note mise à jour', player.rating === null ? `La note de **${player.competitiveName}** a été retirée.` : `**${player.competitiveName}** : ${player.rating}/99`)] });
      return;
    }
  }
}

export const playerCommand: SlashCommand = {
  data,
  defer: (interaction) => (['profile', 'stats', 'history'].includes(interaction.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (interaction) => interaction.options.getSubcommand() === 'card',
  execute,
};

