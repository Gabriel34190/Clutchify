## Ce que change cette PR

<!-- En deux ou trois phrases : quoi et pourquoi. -->

## Type

- [ ] `feature/` nouvelle fonctionnalité
- [ ] `fix/` correction de bug
- [ ] `refactor/` restructuration sans changement de comportement

## Vérifications

- [ ] `npm run typecheck` passe
- [ ] `npm test` passe
- [ ] Testé sur un serveur Discord de test (pas en production)
- [ ] Nouvelles commandes : `npm run commands:deploy` relancé sur le serveur de test
- [ ] Nouvelles variables d'environnement ajoutées à `.env.example` (sans valeur secrète)
- [ ] Données personnelles nouvelles : prises en compte dans `/privacy export` et `/privacy delete`
