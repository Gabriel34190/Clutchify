import { ActionRowBuilder, SlashCommandBuilder, StringSelectMenuBuilder } from 'discord.js';
import { BRAND } from '../../cards/theme.js';
import type { AppContext } from '../context.js';
import { reply } from '../respond.js';
import { customId, type ComponentHandler, type SlashCommand } from '../types.js';
import { brandEmbed } from '../ui/embeds.js';

interface Section {
  id: string;
  emoji: string;
  label: string;
  body: string;
}

const SECTIONS: Section[] = [
  {
    id: 'start',
    emoji: '🚀',
    label: 'Bien démarrer',
    body: [
      '1. Un administrateur lance `/setup` (jeux, rôles, salons).',
      '2. Chaque joueur crée son profil : `/player register`.',
      '3. Un capitaine crée son équipe : `/team create`, puis `/team add`.',
      '4. Un organisateur crée un tournoi : `/tournament create`.',
      '5. Les capitaines inscrivent leur équipe, l’organisateur valide puis lance : `/tournament start`.',
      '',
      '**Niveaux** : Administrateur du serveur › Organisateur (rôle configuré) › Manager / Capitaine (sur leur équipe) › Joueur › Membre.',
    ].join('\n'),
  },
  {
    id: 'teams',
    emoji: '🛡️',
    label: 'Équipes',
    body: [
      '`/team create` — créer une équipe (logo, bannière, couleurs)',
      '`/team profile` — fiche complète : effectif, stats, classement, palmarès',
      '`/team edit` · `/team delete` — modifier / dissoudre',
      '`/team roster` · `/team add` · `/team remove` · `/team role`',
      '`/team captain` — transmettre le brassard',
      '`/team leave` · `/team history` · `/team list`',
      '',
      '_Le capitaine et les managers gèrent leur équipe sans droits d’administration du serveur. Seuls managers et organisateurs peuvent dissoudre une équipe._',
    ].join('\n'),
  },
  {
    id: 'players',
    emoji: '🎮',
    label: 'Joueurs',
    body: [
      '`/player register` — créer ton profil (pseudo, jeu, poste, nationalité facultative, numéro, photo)',
      '`/player profile` · `/player edit` · `/player history`',
      '`/player stats` — filtres par jeu, tournoi et période',
      '`/player transfer` — transfert entre équipes (organisateurs)',
      '`/player rating` — note générale affichée sur la carte (organisateurs)',
    ].join('\n'),
  },
  {
    id: 'cards',
    emoji: '🃏',
    label: 'Cartes',
    body: [
      '`/player card` — Player Card · `/team card` — Team Card',
      'Modèles : **Classic**, **Pro**, **Elite**, **Legendary**, **Special Edition** (bandeau personnalisable).',
      'La carte est générée en privé : télécharge-la ou clique **Publier dans le salon**.',
      '_Les statistiques affichées proviennent uniquement des résultats validés._',
    ].join('\n'),
  },
  {
    id: 'tournaments',
    emoji: '🏆',
    label: 'Tournois',
    body: [
      'Formats : élimination directe, double élimination, round robin, système suisse, phase de groupes, groupes + playoffs.',
      '`/tournament create` → `/tournament register` → `/tournament entries` (validation) → `/tournament start`',
      '`/tournament result` — un capitaine déclare, l’adversaire confirme (ou un organisateur valide directement)',
      '`/tournament live` — panneau en direct : ajouter les équipes, lancer, cliquer sur le vainqueur de chaque match',
      '`/tournament style` — thème, couleur, néon, image de fond et logo du bracket (aperçu immédiat)',
      '`/tournament display` — affichage complet d’un tournoi (nom ou ID à 8 caractères)',
      '`/tournament mvp-vote` — vote de la communauté pour le MVP du tournoi ou d’un match',
      '`/tournament export` · `/tournament import` — fichiers CSV / JSON (reprendre un tournoi)',
      '`/tournament bracket` · `/tournament standings` · `/tournament matches`',
      '`/tournament forfeit` · `/tournament disqualify` · `/tournament cancel`',
      '`/match correct` · `/match schedule` · `/match mvp` — gestion des rencontres',
      'Les équipes avancent automatiquement, les rondes suisses et les playoffs sont générés tout seuls.',
    ].join('\n'),
  },
  {
    id: 'events',
    emoji: '📅',
    label: 'Événements',
    body: [
      'Types : tournoi, scrim, match amical, recrutement, session communautaire, compétition spéciale.',
      '`/event create` — annonce avec boutons d’inscription + événement Discord natif + rappel automatique',
      '`/event list` · `/event info` · `/event register` · `/event unregister` · `/event participants`',
      '`/event cancel` (prévient les inscrits) · `/event complete` (badge de participation)',
    ].join('\n'),
  },
  {
    id: 'stats',
    emoji: '📊',
    label: 'Stats & badges',
    body: [
      '`/leaderboard` — meilleurs joueurs, équipes, capitaines, palmarès, MVP (filtres jeu / tournoi / période)',
      '`/match record` — enregistrer un scrim ou un amical (organisateurs)',
      '`/match history` — derniers résultats',
      '`/achievements view` · `/achievements list` · `/achievements give` · `/achievements revoke`',
      '_Champion, finaliste, invaincu, séries de victoires et première victoire sont attribués automatiquement._',
    ].join('\n'),
  },
  {
    id: 'admin',
    emoji: '⚙️',
    label: 'Administration',
    body: [
      '`/setup` — assistant de configuration',
      '`/config show | games | roles | channels | timezone | cards | team-creation | reset`',
      '`/admin audit` — journal des actions',
      '`/admin export` — toutes les données du serveur en JSON',
      '`/admin import` · `/admin template` — importer joueurs ou historique de matchs (CSV / JSON)',
      '`/privacy info | export | delete` — tes données personnelles (RGPD)',
    ].join('\n'),
  },
];

function view(context: AppContext, id: string) {
  const section = SECTIONS.find((candidate) => candidate.id === id) ?? SECTIONS[0]!;
  const links = [context.config.SUPPORT_URL && `[Support](${context.config.SUPPORT_URL})`, context.config.TERMS_URL && `[Conditions](${context.config.TERMS_URL})`, context.config.PRIVACY_URL && `[Confidentialité](${context.config.PRIVACY_URL})`].filter(Boolean).join(' · ');
  const embed = brandEmbed().setTitle(`${section.emoji} Aide Clutchify — ${section.label}`).setDescription(`${section.body}${links ? `\n\n${links}` : ''}`).setAuthor({ name: `${BRAND.name} · ${BRAND.slogan}` });
  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId('help', 'section'))
    .setPlaceholder('Choisis une rubrique')
    .addOptions(SECTIONS.map((entry) => ({ label: entry.label, value: entry.id, emoji: entry.emoji, default: entry.id === section.id })));
  return { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)] };
}

export const helpCommand: SlashCommand = {
  data: new SlashCommandBuilder().setName('help').setDescription('Aide interactive de Clutchify'),
  defer: () => 'ephemeral',
  async execute(context, interaction) {
    await reply(interaction, view(context, 'start'));
  },
};

export const helpComponents: ComponentHandler = {
  prefix: 'help',
  async handle(context, interaction) {
    if (interaction.isStringSelectMenu()) await interaction.update(view(context, interaction.values[0] ?? 'start'));
  },
};
