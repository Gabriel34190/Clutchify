<p align="center"><img src="assets/banner.png" alt="Clutchify — Play. Compete. Clutch." width="100%"></p>

# Clutchify

**Play. Compete. Clutch.** — la plateforme esport intégrée à Discord : équipes, profils joueurs, Player & Team Cards, tournois avec brackets automatiques, événements, statistiques, classements et récompenses. Multi-serveurs, données isolées par serveur, API prête pour un futur dashboard.

## Fonctionnalités

| Domaine | Ce qui est livré |
|---|---|
| **Équipes** | Création (logo, bannière, couleurs, tag, jeu), fiche complète (effectif, stats, classement, palmarès, derniers résultats), rôles capitaine / titulaire / remplaçant / coach / manager / staff, passation de brassard, historique, dissolution avec confirmation |
| **Joueurs** | Profil (pseudo compétitif, jeu, poste, nationalité facultative, numéro, bio, photo), statistiques filtrables (jeu, tournoi, période), parcours, transferts validés par les organisateurs, note générale attribuée par les organisateurs |
| **Cartes** | Player Cards et Team Cards PNG haute définition, 5 modèles (Classic, Pro, Elite, Legendary, Special Edition à bandeau personnalisable), génération privée puis publication en un clic |
| **Tournois** | Élimination directe, double élimination (avec revanche de grande finale), round robin, système suisse, phase de groupes, groupes + playoffs ; inscriptions avec validation, têtes de série ou tirage, brackets générés et rendus en image, déclaration de score par les capitaines + confirmation adverse, litiges, forfaits, disqualifications, corrections, planification, MVP, progression automatique |
| **Événements** | 6 types, annonce avec boutons d’inscription, places limitées, événement Discord natif, rappels automatiques, annulation avec notification, clôture avec badge de participation |
| **Stats & classements** | Calculés uniquement à partir des résultats validés ; meilleurs joueurs, équipes, capitaines, palmarès, MVP ; filtres jeu / tournoi / période |
| **Récompenses** | Champion, finaliste, invaincu, séries de victoires, première victoire, participation (automatiques) ; meilleur joueur, meilleur capitaine, exploit, MVP de tournoi (décernés) ; badges graphiques |
| **Administration** | Assistant `/setup` en 7 étapes, `/config`, 4 niveaux de permissions + rôles d’équipe, journal d’audit, rôles Discord Joueur/Capitaine synchronisés automatiquement |
| **Confidentialité** | `/privacy export` (JSON) et `/privacy delete` (effacement), purges de rétention automatiques |

## Démarrage rapide (développement, sans PostgreSQL)

Prérequis : **Node.js 26 (LTS)**.

```bash
npm install
cp .env.example .env          # puis renseigner DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_DEV_GUILD_ID
npm run commands:deploy       # enregistre les slash commands sur ton serveur de test
npm run dev                   # lance le bot (rechargement automatique)
```

Par défaut, `DATABASE_URL=pglite:./data/pglite` utilise **PGlite**, un vrai moteur PostgreSQL embarqué : aucune installation de base n’est nécessaire en développement. En production, utilise PostgreSQL (voir [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). Les migrations s’appliquent automatiquement au démarrage.

### Créer l’application Discord

1. [Developer Portal](https://discord.com/developers/applications) → **New Application** → nomme-la *Clutchify*, ajoute `assets/logo.png` comme icône.
2. Onglet **Bot** → **Reset Token** → copie le jeton dans `DISCORD_TOKEN`. Aucun *Privileged Gateway Intent* n’est nécessaire.
3. **General Information** → copie l’*Application ID* dans `DISCORD_CLIENT_ID`.
4. Invite le bot :
   `https://discord.com/oauth2/authorize?client_id=1580344156507602996&scope=bot+applications.commands&permissions=8858487808`
   (Voir les salons, Envoyer des messages, Intégrer des liens, Joindre des fichiers, Voir les anciens messages, Gérer les rôles, Gérer les événements.)
5. Sur le serveur, un administrateur lance `/setup`.

## Commandes

| Commande | Rôle |
|---|---|
| `/help` | Aide interactive par rubrique |
| `/setup` · `/config` | Configuration guidée / directe (administrateurs) |
| `/team create · profile · edit · delete · roster · add · remove · role · captain · leave · history · card · list` | Équipes |
| `/player register · profile · edit · card · stats · history · transfer · rating` | Joueurs |
| `/tournament create · list · info · register · withdraw · entries · start · live · style · display · export · import · mvp-vote · bracket · matches · result · forfeit · standings · disqualify · cancel` | Tournois |
| `/match record · correct · mvp · schedule · history` | Rencontres (scrims, amicaux, corrections) |
| `/event create · list · info · register · unregister · participants · cancel · complete` | Événements |
| `/leaderboard` | Classements |
| `/achievements view · list · give · revoke` | Badges et récompenses |
| `/privacy info · export · delete` | Données personnelles |
| `/admin audit` | Journal d’administration |
| `/admin export` | Export JSON de toutes les données du serveur |
| `/admin import · template` | Import de joueurs ou d’un historique de matchs (CSV / JSON), modèles à remplir |
| `/lol stats` | Rang, victoires et meilleurs champions League of Legends (API Riot ; module activé si `RIOT_API_KEY` est définie) |
| `/cs2 stats` | Niveau, Elo et statistiques FACEIT d’un joueur CS2 (API FACEIT ; `FACEIT_API_KEY`) |
| `/valorant stats` | Rang, RR et meilleur rang VALORANT (API non officielle HenrikDev ; `HENRIKDEV_API_KEY`) |
| `/fortnite stats` | Victoires, K/D et matchs Fortnite, stats publiques uniquement (API non officielle fortnite-api.com ; `FORTNITE_API_KEY`) |

## Scripts

| Script | Description |
|---|---|
| `npm run dev` | Bot en développement (tsx watch) |
| `npm run build` / `npm start` | Compilation TypeScript / lancement de production |
| `npm test` | Tests automatisés (Vitest, base PostgreSQL PGlite en mémoire) |
| `npm run typecheck` | Vérification des types |
| `npm run commands:deploy` | Enregistre les slash commands (serveur de test si `DISCORD_DEV_GUILD_ID`, sinon global) |
| `npm run db:generate` | Génère une migration après modification de `src/db/schema.ts` |
| `npm run db:migrate` | Applique les migrations (également fait au démarrage) |
| `npm run db:backup` | Sauvegarde de la base avec rotation |
| `npm run cards:preview [dossier]` | Rend tous les modèles de cartes avec des données d’exemple |
| `npm run assets:logo` | Exporte `assets/logo.png` et `assets/banner.png` |

## Structure

```
src/
  config/      configuration centralisée et validée (zod)
  db/          schéma Drizzle, client (PostgreSQL / PGlite), migrations
  services/    logique métier pure, sans Discord (équipes, tournois, brackets, stats…)
  cards/       moteur graphique : cartes, badges, brackets, logo, modèles
  bot/         couche Discord : commandes, composants, vues, routeur, permissions
  api/         API HTTP en lecture pour un futur dashboard
  scheduler/   rappels d’événements, purges de rétention
drizzle/       migrations SQL versionnées
tests/         tests unitaires et d’intégration
docs/          architecture, déploiement, conditions d’utilisation, confidentialité
```

## Documentation

- [Architecture et décisions techniques](docs/ARCHITECTURE.md)
- [Déploiement](docs/DEPLOYMENT.md)
- [Conditions d’utilisation](docs/TERMS.md) · [Politique de confidentialité](docs/PRIVACY.md)

## Licences des ressources

Polices **Orbitron** et **Rajdhani** sous SIL Open Font License (`assets/fonts/*OFL*.txt`).
