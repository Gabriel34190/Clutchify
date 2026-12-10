# Architecture de Clutchify

## Choix techniques

| Besoin | Choix | Pourquoi |
|---|---|---|
| Langage | **TypeScript** (strict) | Typage de bout en bout : schéma, services, interactions Discord |
| Discord | **discord.js v14** | Bibliothèque la plus complète et maintenue ; slash commands, boutons, menus, modals, événements natifs |
| Base de données | **PostgreSQL** + **Drizzle ORM** | Relationnel, contraintes d’unicité partielles (anti-doublons garantis en base), requêtes paramétrées, migrations SQL versionnées |
| Base embarquée | **PGlite** | Vrai moteur PostgreSQL en WASM : tests d’intégration fidèles et développement sans serveur de base |
| Images | **@napi-rs/canvas** | Rendu Skia, binaires précompilés, aucune dépendance système |
| Validation | **zod** (configuration) + validateurs dédiés (entrées) | |
| Logs | **pino** | JSON structuré en production, masquage des secrets |
| Tests | **Vitest** | |
| API | `node:http` natif | Une API en lecture ne justifie pas un framework |

Dépendances de production : 7 (`discord.js`, `drizzle-orm`, `pg`, `@electric-sql/pglite`, `@napi-rs/canvas`, `zod`, `pino`).

## Couches

```
Discord ──► bot/router ──► bot/commands, bot/views ──► services ──► db
                │                                         ▲
                └─ erreurs, anti-spam, interactions       │
                   expirées                               │
API HTTP ─────────────────────────────────────────────────┘
```

- **services/** contient toute la logique métier et toutes les vérifications de permissions. Aucune dépendance à Discord : le bot et l’API (et demain un dashboard) appellent les mêmes fonctions. Aucune règle métier n’est dupliquée dans les commandes.
- **bot/** traduit les interactions Discord en appels de services et les résultats en embeds, images et boutons. Les vues (`bot/views`) sont partagées entre commandes et boutons.
- **cards/** est un moteur de rendu pur (données → PNG). Un modèle de carte est une simple entrée de configuration dans `cards/templates.ts`.
- **services/bracket.ts** est un moteur de brackets pur, testé par simulation.

## Multi-serveurs et isolation

Chaque table métier porte `guild_id` et chaque requête de service filtre dessus. Les identifiants reçus des boutons et de l’autocomplétion sont toujours revérifiés avec le `guild_id` de l’interaction : un identifiant d’un autre serveur renvoie « introuvable ». La suppression d’un serveur supprime en cascade toutes ses données.

## Interactions Discord

- **Stateless** : chaque bouton / menu / modal porte son contexte dans son `custom_id` (`cf:<module>:<action>:<args>`). Ils fonctionnent même après un redémarrage, sans collecteur en mémoire.
- **Accusé immédiat** : le routeur diffère la réponse (`deferReply`) avant tout traitement, ce qui évite l’expiration de 3 secondes ; les commandes qui ouvrent un modal font exception.
- **Erreurs** : les erreurs métier (`UserError`, `PermissionError`, `NotFoundError`, `ConflictError`) deviennent des messages clairs et privés ; les erreurs inattendues sont journalisées avec une référence courte affichée à l’utilisateur. Les interactions expirées (codes 10062, 40060) sont ignorées proprement.
- **Anti-spam** : 6 commandes / 10 s par utilisateur, 3 rendus d’image / 20 s.
- **Intents** : uniquement `Guilds` (non privilégié). Le bot ne lit ni le contenu des messages ni la liste des membres.

## Permissions

| Niveau | Source | Exemples de droits |
|---|---|---|
| Administrateur Clutchify | `BOT_OWNER_IDS` | Tout |
| Administrateur du serveur | Permission Discord *Administrateur* ou *Gérer le serveur* | Configuration, journal, réinitialisation, + droits organisateur |
| Organisateur | Rôle configuré | Tournois, événements, validation des résultats, transferts, notes, récompenses |
| Manager | Rôle dans une équipe | Gérer *son* équipe, nommer des managers, dissoudre l’équipe |
| Capitaine | Rôle dans une équipe | Gérer *son* équipe (membres, infos, inscriptions, scores) |
| Joueur / Membre | — | Son propre profil, inscriptions aux événements |

Les vérifications sont faites dans les services (`services/permissions.ts`), jamais seulement dans l’interface.

## Modèle de données (résumé)

`guilds` · `players` (1 profil par utilisateur et par serveur) · `teams` (suppression logique) · `team_members` (historisé : `joined_at` / `left_at`) · `transfers` · `tournaments` · `tournament_entries` · `matches` (tournoi, scrim ou amical ; pointeurs `next` / `loser_next`) · `match_participants` (composition figée à la validation) · `events` · `event_registrations` · `awards` · `audit_logs` · `media` (images ré-encodées).

Contraintes garanties **par la base** : un joueur dans un seul effectif actif par serveur ; un seul capitaine actif par équipe ; noms d’équipe uniques par serveur (insensible à la casse) ; une inscription par équipe et par tournoi ; une inscription par membre et par événement ; une récompense automatique jamais attribuée deux fois.

## Moteur de brackets

- **Élimination** : placement standard des têtes de série (1 c. 16, 8 c. 9…). Les exemptions sont résolues à la génération : un match qui n’aurait qu’une équipe n’est pas créé et l’équipe est placée directement au tour suivant ; le loser bracket est simplifié de la même façon. Résultat : tout match créé reçoit deux vraies équipes, l’avancement est un simple suivi de pointeur.
- **Double élimination** : winner bracket, loser bracket (ordre de repêchage alterné pour limiter les revanches immédiates), grande finale, revanche si l’équipe issue du loser bracket gagne.
- **Round robin** : méthode du cercle.
- **Suisse** : appariement par classement en évitant les revanches (retour sur trace), exemption au moins bien classé n’en ayant pas encore eu ; départage victoires → Buchholz → différence de manches → confrontation directe.
- **Groupes** : répartition en serpentin, round robin par groupe ; en *groupes + playoffs*, les qualifiés sont placés en élimination directe (premiers de groupe en têtes de série).

Les tests simulent des brackets complets de 2 à 33 équipes avec des vainqueurs aléatoires et vérifient les invariants (chaque équipe éliminée l’est après exactement 1 ou 2 défaites, nombre exact de matchs, un seul champion).

## Statistiques

Aucune statistique n’est saisie ni estimée : tout est agrégé en SQL à partir des matchs validés, des compositions figées et des récompenses.

## Décisions prises (informations non précisées dans le cahier des charges)

| Sujet | Décision |
|---|---|
| Langue | Interface en français ; noms de commandes en anglais (convention Discord) |
| Effectif | Un joueur appartient à un seul effectif (capitaine/titulaire/remplaçant) par serveur ; les rôles de staff peuvent se cumuler |
| Création d’équipe | Ouverte à tous par défaut, restreignable aux organisateurs (`/config team-creation`) |
| Transferts | Validés par les organisateurs uniquement (un capitaine ne peut pas « débaucher » un joueur) |
| Capitaine | Doit transmettre le brassard avant de quitter l’équipe |
| Suppression d’équipe | Logique : l’historique et les résultats restent cohérents ; impossible pendant un tournoi en cours |
| Scores | Pas de match nul ; format Bo impair ; le score doit être cohérent avec le Bo |
| Validation des scores | Organisateur : immédiate. Capitaine : déclaration puis confirmation par l’adversaire ; deux déclarations identiques valident automatiquement, deux déclarations différentes créent un litige signalé aux organisateurs |
| Stats individuelles | Composition = capitaine + titulaires actifs au moment de la validation (passer un remplaçant titulaire avant validation pour le compter) ; forfaits et exemptions exclus des stats individuelles mais comptés pour l’équipe |
| Note générale des cartes | Attribuée uniquement par les organisateurs ; non affichée si absente |
| Images | Téléversées via Discord, téléchargées uniquement depuis le CDN Discord, vérifiées, redimensionnées et ré-encodées en PNG, stockées en base (les URL d’attachements Discord expirent) |
| Corrections | Possibles tant que le match suivant n’est pas joué (et, en suisse / groupes, tant que la phase suivante n’est pas générée) ; figées une fois le tournoi terminé |
| Groupes sans playoffs | Le meilleur premier de groupe est sacré |
| Badge de participation | Attribué à la clôture de l’événement aux inscrits ayant un profil joueur |
| Rétention | Données d’un serveur supprimées 30 jours après le retrait du bot ; journal d’audit conservé 365 jours |

## Sécurité

| Risque | Mesure |
|---|---|
| Injection SQL | Requêtes Drizzle paramétrées ; les rares fragments SQL bruts n’interpolent que des paramètres liés |
| Entrées utilisateur | Longueurs, formats (couleurs, codes pays, dates, scores, Bo) validés dans les services ; neutralisation de `@everyone` / `@here` ; mentions désactivées par défaut sur le client |
| Élévation de privilèges | Contrôles dans les services, sur chaque action, y compris les boutons ; identifiants revérifiés avec le serveur de l’interaction |
| Doubles inscriptions / courses | Index uniques partiels en base, verrous `SELECT … FOR UPDATE` sur les matchs, tournois et événements (test de 8 inscriptions simultanées pour 3 places) |
| Actions irréversibles | Confirmation par bouton (dissolution, lancement, disqualification, annulation, effacement RGPD, réinitialisation) |
| Fichiers | Téléchargement limité au CDN Discord (pas de SSRF), taille bornée, décodage puis ré-encodage PNG |
| Spam / abus | Limitation par utilisateur côté bot, par IP côté API ; gestion des limites de débit Discord par discord.js (journalisées) |
| Secrets | Variables d’environnement uniquement, `.env` ignoré par git, masqués dans les logs ; jeton API comparé en temps constant |
| Traçabilité | Journal d’audit de toutes les actions de gestion (`/admin audit`) |
| Dépendances | `npm audit --omit=dev` : 0 vulnérabilité. Les alertes restantes concernent uniquement `drizzle-kit` (outil de développement pour générer les migrations, jamais exécuté en production) |

## Limites connues et évolutions

- Une seule instance du bot (pas de sharding). Discord impose le sharding au-delà de 2 500 serveurs : il faudra alors utiliser le `ShardingManager` de discord.js et déplacer l’anti-spam en mémoire vers Redis. Les tâches planifiées sont déjà idempotentes et sûres en multi-instances.
- L’API est en lecture seule ; un dashboard d’écriture nécessitera une authentification OAuth2 Discord par utilisateur (les services et leurs contrôles de permissions sont prêts à être réutilisés).

## Statistiques de jeux (modules indépendants)

```
src/core/                     commun à tous les jeux
├── http/httpClient.ts        fetch + délai max, 1 relance (réseau, 5xx, 429 court), erreurs typées
├── http/rateLimiter.ts       limite d'appels sortants par fournisseur (plusieurs fenêtres)
├── cache/ttlCache.ts         cache mémoire borné avec durée de vie, fusion des appels simultanés
└── games/
    ├── types.ts              contrat GameModuleDefinition + format normalisé PlayerStats
    ├── registry.ts           charge chaque module isolément (un module en panne n'arrête rien)
    ├── config.ts             aides zod pour la configuration propre à chaque jeu
    ├── errors.ts             erreurs communes + traduction des pannes HTTP en messages clairs
    └── statsEmbed.ts         un seul gabarit d'embed pour tous les jeux
src/games/
├── index.ts                  liste des modules (une ligne par jeu)
└── <jeu>/                    config.ts, api/, services/, commands/, errors.ts, index.ts
```

Règles :

- Un module de jeu n'importe **jamais** un autre module de jeu. Il n'utilise que `src/core` et les utilitaires du bot (`bot/types`, `bot/ui`).
- Chaque module lit **ses propres** variables d'environnement (`<JEU>_ENABLED`, clés d'API) dans son `config.ts`. Sans clé, il est désactivé et sa commande n'est pas enregistrée ; le reste du bot démarre normalement.
- Une panne d'API (délai dépassé, 5xx, limite atteinte, clé refusée) devient un message « Service indisponible » pour cette commande uniquement, et un log étiqueté `game: <id>`.
- Les clés circulent uniquement dans les en-têtes HTTP (jamais dans les URL journalisées) et sont masquées dans les logs.
- Seules les valeurs réellement renvoyées par l'API sont affichées. Une source non officielle est signalée comme telle dans l'embed.
- Après avoir activé ou désactivé un jeu, relancer `npm run commands:deploy`.
