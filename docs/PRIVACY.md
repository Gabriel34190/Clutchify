# Politique de confidentialité — Clutchify

_Dernière mise à jour : 10 décembre 2026_

Cette politique explique quelles données le bot Discord **Clutchify** traite, pourquoi, combien de temps, et comment exercer vos droits.

> Les mentions entre crochets doivent être complétées par l’éditeur avant publication.

## 1. Responsable du traitement

Gabriel Rouchon, développeur indépendant. Contact : les [issues GitHub du projet](https://github.com/Gabriel34190/Clutchify/issues).

Chaque serveur Discord qui utilise Clutchify est administré par ses propres administrateurs, qui décident des équipes, tournois et événements qui y sont créés.

## 2. Données traitées

| Catégorie | Données | Origine |
|---|---|---|
| Identifiants Discord | Identifiant d’utilisateur, identifiant du serveur, identifiants des rôles et salons configurés | Discord, lors de vos interactions avec le bot |
| Profil joueur | Pseudo compétitif, jeu principal, poste, numéro, courte bio | Saisis par vous (ou par un organisateur) |
| Données facultatives | Nationalité (code pays), photo de profil téléversée | Saisies volontairement par vous |
| Équipes | Appartenances, rôles dans l’équipe, dates d’arrivée et de départ, transferts | Actions des capitaines, managers et organisateurs |
| Compétition | Résultats des matchs validés, compositions d’équipe au moment de la validation, inscriptions aux tournois, récompenses, note générale attribuée par un organisateur | Actions des organisateurs et capitaines |
| Événements | Inscriptions aux événements | Vos inscriptions |
| Votes MVP | Le joueur pour lequel vous avez voté (un vote par vote MVP) | Votre vote |
| Imports | Profils et résultats importés depuis un fichier CSV/JSON | Fichier fourni par un organisateur |
| Journal d’administration | Auteur, type d’action, cible et date des actions de gestion (création d’équipe, validation de score, etc.) | Généré automatiquement |

**Clutchify ne collecte pas** : votre mot de passe Discord, votre adresse e-mail, le contenu de vos messages, la liste des membres du serveur. Le bot n’utilise aucun « intent » privilégié de Discord.

Votre nom d’utilisateur et votre avatar Discord ne sont pas enregistrés : l’avatar est récupéré auprès de Discord au moment de générer une carte, puis n’est pas conservé.

Les images téléversées (logos, bannières, photos) sont vérifiées, redimensionnées et ré-encodées avant d’être enregistrées.

## 3. Finalités et bases légales

| Finalité | Base légale (RGPD) |
|---|---|
| Fournir les fonctionnalités demandées : profils, équipes, tournois, événements, cartes | Exécution du service que vous utilisez (art. 6.1.b) |
| Calculer statistiques, classements et récompenses à partir des résultats validés | Intérêt légitime de la communauté à organiser ses compétitions (art. 6.1.f) |
| Nationalité et photo de profil | Consentement, matérialisé par leur saisie volontaire ; retrait possible à tout moment via `/player edit` (art. 6.1.a) |
| Journal d’administration et sécurité | Intérêt légitime : traçabilité des actions de gestion, prévention des abus (art. 6.1.f) |

Aucune donnée n’est vendue, utilisée à des fins publicitaires ni transmise à des tiers en dehors des sous-traitants techniques listés ci-dessous.

## 4. Visibilité

Les profils, équipes, résultats, classements et cartes sont visibles par les membres du serveur Discord concerné. Les données d’un serveur ne sont jamais affichées sur un autre serveur. Les cartes générées sont envoyées en privé ; elles ne deviennent visibles par tous que si vous choisissez de les publier.

## 5. Durées de conservation

| Données | Durée |
|---|---|
| Profil, équipes, résultats, récompenses, inscriptions | Tant que le bot est présent sur le serveur, jusqu’à votre demande d’effacement ou la réinitialisation du serveur par un administrateur (`/config reset`) |
| Fichiers de tournoi (CSV/JSON, noms d’équipes et résultats, aucune donnée de joueur) | Comme les données du tournoi ; supprimés avec les données du serveur |
| Toutes les données d’un serveur après retrait du bot | Supprimées automatiquement **30 jours** après le retrait |
| Journal d’administration | Supprimé automatiquement après **365 jours** |
| Sauvegardes | 14 jours (rotation des 14 dernières sauvegardes quotidiennes) |

## 6. Vos droits

Conformément au RGPD, vous disposez des droits d’accès, de rectification, d’effacement, d’opposition et de limitation.

- **Accès / portabilité** : `/privacy export` vous envoie, en privé, un fichier JSON contenant vos données (pour le serveur courant ou pour tous les serveurs).
- **Rectification** : `/player edit`.
- **Effacement** : `/privacy delete` supprime définitivement votre profil, vos appartenances aux équipes, votre historique individuel, vos récompenses, vos inscriptions et vos votes MVP (serveur courant ou tous les serveurs) ; votre identifiant est retiré du journal d’administration. Les résultats collectifs des équipes (score d’un match entre deux équipes) ne sont pas des données personnelles et sont conservés.
- **Autres demandes** : ouvrez une demande via les [issues GitHub du projet](https://github.com/Gabriel34190/Clutchify/issues). Réponse sous un mois au plus.

Vous pouvez introduire une réclamation auprès de l’autorité de protection des données de votre pays (en France : la CNIL, www.cnil.fr).

## 7. Sécurité

- Accès à la base de données réservé au serveur d’hébergement ; secrets (jeton du bot, mots de passe) stockés en variables d’environnement, jamais dans le code.
- Requêtes SQL paramétrées ; validation de toutes les entrées.
- Chaque action vérifie les permissions de son auteur ; les actions de gestion sont journalisées.
- Images téléchargées uniquement depuis le CDN de Discord et ré-encodées.

## 8. Sous-traitants et localisation

- **Discord Inc.** — plateforme sur laquelle le bot fonctionne ([politique de confidentialité de Discord](https://discord.com/privacy)).
- **Hébergeur** — hébergement du bot et de la base de données. _Nom et localisation à compléter lors de la mise en production ; si l’hébergement est situé hors de l’Union européenne, les garanties encadrant le transfert seront précisées ici._

## 9. Mineurs

L’utilisation de Discord est soumise à un âge minimum fixé par Discord selon les pays. Clutchify ne collecte pas sciemment de données au-delà de ce que Discord autorise ; les données facultatives (nationalité, photo) ne sont jamais obligatoires.

## 10. Modifications

Toute modification de cette politique sera publiée sur cette page avec une nouvelle date de mise à jour.
