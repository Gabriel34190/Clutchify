# Contribuer à Clutchify

Clutchify est développé à plusieurs sur le même dépôt. Ces règles évitent qu'on se marche dessus.

## Branches

| Branche | Rôle |
|---|---|
| `main` | Stable. Uniquement du code fonctionnel et validé. **On ne développe jamais dessus.** |
| `develop` | Intégration des nouvelles fonctionnalités. Base de toutes les branches de travail. |
| `feature/nom-fonctionnalite` | Une nouvelle fonctionnalité (ex. `feature/game-valorant`). |
| `fix/nom-correction` | Une correction de bug (ex. `fix/bracket-crown`). |
| `refactor/nom-refactoring` | Une restructuration sans changement de comportement. |

Noms en minuscules, mots séparés par des tirets.

## Cycle de travail

```bash
git checkout develop
git pull
git checkout -b feature/ma-fonctionnalite
# … travail, petits commits ciblés …
git push -u origin feature/ma-fonctionnalite
```

Puis ouvrir une **Pull Request vers `develop`** sur GitHub. Le modèle de PR liste les vérifications.

- Une PR = un sujet. Pas de reformatage ni de renommage sans rapport avec le sujet.
- Avant de pousser : `git pull --rebase origin develop` si `develop` a avancé, puis `npm run typecheck` et `npm test`.
- La CI (GitHub Actions) vérifie types, tests et build sur chaque PR. **On ne fusionne pas une PR rouge.**
- On ne fait jamais de `git push --force` sur `main`, `develop` ou la branche de quelqu'un d'autre.
- `develop` est fusionné dans `main` par une PR quand l'ensemble est validé sur un serveur de test.

## Environnement de développement

Chaque développeur a **sa propre application Discord de test** (son token, son `DISCORD_CLIENT_ID`) et son propre serveur de test, renseigné dans `DISCORD_DEV_GUILD_ID`. Deux processus avec le même token traiteraient chaque commande deux fois.

- `.env` n'est jamais commité. Toute nouvelle variable va dans `.env.example`, sans valeur secrète.
- Les clés d'API des jeux sont personnelles à chaque développeur.

## Où mettre le code

Voir [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). En résumé, pour les statistiques de jeux :

- `src/core/` : code commun (HTTP, cache, registre des modules de jeux). À modifier avec précaution : tous les jeux en dépendent.
- `src/games/<jeu>/` : tout ce qui concerne un jeu, et rien d'autre. Un module de jeu n'importe jamais le code d'un autre jeu.

Deux développeurs peuvent ainsi travailler en parallèle sur deux jeux sans conflit.
