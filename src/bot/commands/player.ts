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
  .addSubcommand((s) =>
    s
      .setName('register')
      .setDescription('Créer ou mettre à jour ton profil joueur')
      .addStringOption((o) => o.setName('name').setDescription('Pseudo compétitif').setRequired(true).setMinLength(2).setMaxLength(32))
      .addStringOption((o) => o.setName('game').setDescription('Jeu principal').setAutocomplete(true).setMaxLength(40))
      .addStringOption((o) => o.setName('position').setDescription('Poste / rôle en jeu').setMaxLength(32))
      .addStringOption((o) => o.setName('nationality').setDescription('Code pays à 2 lettres (facultatif)').setMinLength(2).setMaxLength(2))
      .addIntegerOption((o) => o.setName('number').setDescription('Numéro de joueur (0-99)').setMinValue(0).setMaxValue(99))
      .addStringOption((o) => o.setName('bio').setDescription('Courte bio').setMaxLength(200))
      .addAttachmentOption((o) => o.setName('photo').setDescription('Photo pour ta carte (sinon ton avatar Discord)')),
  )
  .addSubcommand((s) =>
    s
      .setName('profile')
      .setDescription('Afficher un profil')
      .addUserOption((o) => o.setName('user').setDescription('Joueur (par défaut : toi)')),
  )
  .addSubcommand((s) =>
    s
      .setName('edit')
      .setDescription('Modifier un profil (le tien, ou n’importe lequel pour un organisateur)')
      .addUserOption((o) => o.setName('user').setDescription('Joueur (organisateurs)'))
      .addStringOption((o) => o.setName('name').setDescription('Pseudo compétitif').setMinLength(2).setMaxLength(32))
      .addStringOption((o) => o.setName('game').setDescription('Jeu principal (« - » pour retirer)').setAutocomplete(true).setMaxLength(40))
      .addStringOption((o) => o.setName('position').setDescription('Poste (« - » pour retirer)').setMaxLength(32))
      .addStringOption((o) => o.setName('nationality').setDescription('Code pays (« - » pour retirer)').setMaxLength(2))
      .addIntegerOption((o) => o.setName('number').setDescription('Numéro (-1 pour retirer)').setMinValue(-1).setMaxValue(99))
      .addStringOption((o) => o.setName('bio').setDescription('Bio (« - » pour retirer)').setMaxLength(200))
      .addAttachmentOption((o) => o.setName('photo').setDescription('Nouvelle photo'))
      .addBooleanOption((o) => o.setName('remove_photo').setDescription('Revenir à l’avatar Discord')),
  )
  .addSubcommand((s) =>
    s
      .setName('card')
      .setDescription('Générer une Player Card')
      .addUserOption((o) => o.setName('user').setDescription('Joueur (par défaut : toi)'))
      .addStringOption((o) => o.setName('template').setDescription('Modèle').addChoices(...templateChoices))
      .addStringOption((o) => o.setName('edition').setDescription('Texte du bandeau (édition spéciale)').setMaxLength(24)),
  )
  .addSubcommand((s) =>
    s
      .setName('stats')
      .setDescription('Statistiques détaillées')
      .addUserOption((o) => o.setName('user').setDescription('Joueur (par défaut : toi)'))
      .addStringOption((o) => o.setName('game').setDescription('Filtrer par jeu').setAutocomplete(true))
      .addStringOption((o) => o.setName('tournament').setDescription('Filtrer par tournoi').setAutocomplete(true))
      .addStringOption((o) => o.setName('period').setDescription('Période').addChoices(...PERIOD_CHOICES)),
  )
  .addSubcommand((s) =>
    s
      .setName('history')
      .setDescription('Parcours : transferts et titres')
      .addUserOption((o) => o.setName('user').setDescription('Joueur (par défaut : toi)')),
  )
  .addSubcommand((s) =>
    s
      .setName('transfer')
      .setDescription('Transférer un joueur vers une équipe (organisateurs)')
      .addUserOption((o) => o.setName('user').setDescription('Joueur').setRequired(true))
      .addStringOption((o) => o.setName('to').setDescription('Équipe d’arrivée').setRequired(true).setAutocomplete(true))
      .addStringOption((o) =>
        o.setName('role').setDescription('Rôle').addChoices({ name: 'Titulaire', value: 'player' }, { name: 'Remplaçant', value: 'substitute' }),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName('rating')
      .setDescription('Attribuer la note générale affichée sur la carte (organisateurs)')
      .addUserOption((o) => o.setName('user').setDescription('Joueur').setRequired(true))
      .addIntegerOption((o) => o.setName('value').setDescription('Note 0-99 (-1 pour retirer)').setRequired(true).setMinValue(-1).setMaxValue(99)),
  );

const clear = (v: string | null) => (v === null ? undefined : v.trim() === '-' ? null : v);

async function execute(ctx: AppContext, i: ChatInputCommandInteraction): Promise<void> {
  const { actor, guild } = await actorFrom(ctx, i);
  const sub = i.options.getSubcommand();
  const target = i.options.getUser('user') ?? i.user;
  const self = target.id === i.user.id;
  if (target.bot) throw new UserError('Les bots n’ont pas de profil joueur.');

  switch (sub) {
    case 'register': {
      const photo = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('photo'), 'player_avatar', i.user.id);
      const p = await registerPlayer(ctx.db, actor, {
        competitiveName: i.options.getString('name', true),
        mainGame: i.options.getString('game'),
        position: i.options.getString('position'),
        nationality: i.options.getString('nationality'),
        jerseyNumber: i.options.getInteger('number'),
        bio: i.options.getString('bio'),
        ...(photo ? { avatarMediaId: photo } : {}),
      });
      const profile = await buildPlayerProfile(ctx, p, i.user);
      await reply(i, { content: '✅ Profil enregistré ! Génère ta carte avec `/player card`.', ...profile });
      return;
    }
    case 'profile': {
      const p = await requirePlayerByUser(ctx.db, actor.guildId, target.id, self);
      await reply(i, await buildPlayerProfile(ctx, p, target));
      return;
    }
    case 'edit': {
      const photo = await saveAttachment(ctx, actor.guildId, i.options.getAttachment('photo'), 'player_avatar', i.user.id);
      const num = i.options.getInteger('number');
      const patch: PlayerProfileInput = {
        competitiveName: i.options.getString('name') ?? undefined,
        mainGame: clear(i.options.getString('game')),
        position: clear(i.options.getString('position')),
        nationality: clear(i.options.getString('nationality')),
        jerseyNumber: num === null ? undefined : num < 0 ? null : num,
        bio: clear(i.options.getString('bio')),
      };
      if (photo) patch.avatarMediaId = photo;
      else if (i.options.getBoolean('remove_photo')) patch.avatarMediaId = null;
      const p = await updatePlayer(ctx.db, actor, target.id, patch);
      await reply(i, { content: '✅ Profil mis à jour.', ...(await buildPlayerProfile(ctx, p, target)) });
      return;
    }
    case 'card': {
      const p = await requirePlayerByUser(ctx.db, actor.guildId, target.id, self);
      const template = i.options.getString('template') ?? guild.defaultCardTemplate;
      const edition = optionalText(i.options.getString('edition'), 'Bandeau', 24);
      const png = await renderPlayerCardFor(ctx, p, target, template, edition);
      await reply(i, {
        content: `🃏 Player Card de **${p.competitiveName}** · ${CARD_TEMPLATES[template as keyof typeof CARD_TEMPLATES]?.label ?? template}. Télécharge l’image ou publie-la dans le salon.`,
        files: [pngAttachment(png, `card-${p.competitiveName}-${template}`)],
        components: edition ? [] : [cardShareRow('p', p.id, template)],
      });
      return;
    }
    case 'stats': {
      const p = await requirePlayerByUser(ctx.db, actor.guildId, target.id, self);
      const tVal = i.options.getString('tournament');
      const tournament = tVal ? await findTournament(ctx.db, actor.guildId, tVal) : undefined;
      const period = (i.options.getString('period') ?? 'all') as Period;
      const game = i.options.getString('game') ?? undefined;
      const s = await playerStats(ctx.db, actor.guildId, p.id, { game, tournamentId: tournament?.id, since: periodStart(period) });
      const filters = [game && `Jeu : ${game}`, tournament && `Tournoi : ${tournament.name}`, period !== 'all' && `Période : ${PERIOD_CHOICES.find((c) => c.value === period)?.name}`].filter(Boolean).join(' · ');
      const e = brandEmbed()
        .setTitle(`📊 Statistiques — ${p.competitiveName}`)
        .setDescription(`${filters || 'Toutes compétitions confondues'}\n_Calculées uniquement à partir des résultats validés._`)
        .addFields(
          field('Matchs joués', s.played),
          field('Victoires', s.wins),
          field('Défaites', s.losses),
          field('Win rate', winRate(s.winRate)),
          field('Tournois disputés', s.tournaments),
          field('Titres', s.titles),
          field('Finales perdues', s.finals),
          field('MVP', s.mvps),
          field('Matchs comme capitaine', s.captainPlayed ? `${s.captainWins}V / ${s.captainPlayed}` : '—'),
        );
      await reply(i, { embeds: [e] });
      return;
    }
    case 'history': {
      const p = await requirePlayerByUser(ctx.db, actor.guildId, target.id, self);
      await reply(i, { embeds: [await buildPlayerHistory(ctx, p)] });
      return;
    }
    case 'transfer': {
      const to = await findTeam(ctx.db, actor.guildId, i.options.getString('to', true));
      const res = await transferPlayer(ctx.db, actor, target.id, to.id, (i.options.getString('role') ?? 'player') as 'player' | 'substitute');
      await syncMemberRoles(ctx, guild, [target.id]);
      await reply(i, { embeds: [successEmbed('Transfert validé', `🔁 **${res.player.competitiveName}** : ${res.from ? `**${res.from.name}**` : 'agent libre'} → **${res.to.name}**`)] });
      return;
    }
    case 'rating': {
      if (!isOrganizer(actor)) throw new UserError('Seuls les organisateurs attribuent une note générale.');
      const v = i.options.getInteger('value', true);
      const p = await setPlayerRating(ctx.db, actor, target.id, v < 0 ? null : v);
      await reply(i, { embeds: [successEmbed('Note mise à jour', p.rating === null ? `La note de **${p.competitiveName}** a été retirée.` : `**${p.competitiveName}** : ${p.rating}/99`)] });
      return;
    }
  }
}

export const playerCommand: SlashCommand = {
  data,
  defer: (i) => (['profile', 'stats', 'history'].includes(i.options.getSubcommand()) ? 'public' : 'ephemeral'),
  heavy: (i) => i.options.getSubcommand() === 'card',
  execute,
};

