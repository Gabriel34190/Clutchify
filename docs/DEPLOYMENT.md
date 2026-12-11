# Déploiement de Clutchify

## Prérequis

- Une application Discord (voir le README) : `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`.
- Node.js 26 (LTS) **ou** Docker.
- PostgreSQL 14+ en production (PGlite convient au développement et aux très petites installations mono-serveur).

## Option A — Docker Compose (recommandé)

```bash
cp .env.example .env
# Renseigner : DISCORD_TOKEN, DISCORD_CLIENT_ID, POSTGRES_PASSWORD (fort), BOT_OWNER_IDS
docker compose up -d --build
docker compose run --rm bot node dist/bot/deploy-commands.js   # enregistrement global des commandes
docker compose logs -f bot
```

Les migrations s’appliquent automatiquement à chaque démarrage. L’enregistrement global des commandes peut prendre jusqu’à une heure pour se propager ; il n’est à refaire que lorsque les commandes changent.

## Option B — Serveur Linux + systemd

```bash
git clone <dépôt> /opt/clutchify && cd /opt/clutchify
npm ci && npm run build && npm prune --omit=dev
cp .env.example .env   # DATABASE_URL=postgres://… ; NODE_ENV=production
npm run commands:deploy:prod
```

`/etc/systemd/system/clutchify.service` :

```ini
[Unit]
Description=Clutchify Discord bot
After=network-online.target postgresql.service

[Service]
WorkingDirectory=/opt/clutchify
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=5
User=clutchify
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now clutchify
journalctl -u clutchify -f
```

## Option C — Plateformes managées (Railway, Render, Fly.io…)

- Commande de build : `npm ci && npm run build` ; commande de démarrage : `npm start`.
- Ajouter une base PostgreSQL managée et renseigner `DATABASE_URL` (et `DATABASE_SSL=true` si le fournisseur l’exige).
- Le bot est un *worker* : aucun port public n’est nécessaire, sauf si l’API est activée.

## Variables d’environnement

Voir `.env.example`, commenté ligne par ligne. Les secrets ne doivent jamais être commités (`.env` est ignoré par git).

## Mise à jour

```bash
git pull && npm ci && npm run build && sudo systemctl restart clutchify
# ou : docker compose up -d --build
```

Si des commandes ont changé : `npm run commands:deploy:prod`.

Pour faire évoluer le schéma : modifier `src/db/schema.ts`, lancer `npm run db:generate`, relire le SQL généré dans `drizzle/`, commiter. La migration sera appliquée au prochain démarrage.

## Sauvegardes

```bash
npm run db:backup -- /var/backups/clutchify     # pg_dump requis pour PostgreSQL
```

Exemple de tâche cron quotidienne (rotation : 14 sauvegardes, réglable avec `BACKUP_KEEP`) :

```
15 4 * * * cd /opt/clutchify && /usr/bin/npx tsx scripts/backup.ts /var/backups/clutchify >> /var/log/clutchify-backup.log 2>&1
```

Restauration : `pg_restore --clean --no-owner -d "$DATABASE_URL" clutchify-<date>.dump`.

Pensez à copier les sauvegardes hors du serveur et à tester une restauration régulièrement. Les sauvegardes contiennent des données personnelles : leur durée de conservation doit correspondre à celle annoncée dans la politique de confidentialité.

## API HTTP (optionnelle)

```
API_ENABLED=true
API_TOKEN=<64 caractères aléatoires>
```

- `GET /health` — état (sans authentification)
- `GET /v1/guilds/:guildId/teams[?game=]`, `/teams/:teamId`
- `GET /v1/guilds/:guildId/players/:userId`
- `GET /v1/guilds/:guildId/tournaments`, `/tournaments/:id`
- `GET /v1/guilds/:guildId/leaderboard?type=players|teams|captains|titles|team_titles|mvp&game=&period=&sort=`
- `GET /v1/guilds/:guildId/media/:mediaId` — image PNG

En-tête requis : `Authorization: Bearer <API_TOKEN>`. Exposer l’API derrière un reverse proxy HTTPS (Caddy, Nginx) ; dans `docker-compose.yml` elle n’écoute que sur `127.0.0.1`.

## Supervision

- Logs JSON sur la sortie standard (`LOG_LEVEL`), secrets masqués.
- Chaque erreur inattendue est journalisée avec une référence affichée à l’utilisateur : rechercher `"ref":"<code>"` dans les logs.
- `GET /health` vérifie la connexion à la base (si l’API est activée).

## Pages légales pour la validation Discord

Discord demande des URL publiques pour les conditions d’utilisation et la politique de confidentialité. Publier `docs/TERMS.md` et `docs/PRIVACY.md` (par exemple via GitHub Pages) **après avoir complété les mentions entre crochets**, puis renseigner `TERMS_URL` / `PRIVACY_URL` dans `.env` et dans le Developer Portal.
