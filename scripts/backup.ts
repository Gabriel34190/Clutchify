/**
 * Database backup with rotation.
 *  - PostgreSQL: `pg_dump` custom format (restore with `pg_restore`). pg_dump must be installed.
 *    Credentials are passed through PG* environment variables, never on the command line.
 *  - PGlite: copies the data directory.
 * Usage: npm run db:backup [-- <output dir>]   (default ./backups, keeps the 14 latest)
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { config } from '../src/config/env.js';

const KEEP = Number(process.env.BACKUP_KEEP ?? 14);
const outDir = path.resolve(process.argv[2] ?? 'backups');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

function rotate(prefix: string): void {
  const files = readdirSync(outDir)
    .filter((f) => f.startsWith(prefix))
    .map((f) => ({ f, t: statSync(path.join(outDir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(KEEP)) rmSync(path.join(outDir, f), { recursive: true, force: true });
}

if (config.DATABASE_URL.startsWith('pglite:')) {
  const src = config.DATABASE_URL.slice('pglite:'.length);
  if (src === 'memory') throw new Error('Base en mémoire : rien à sauvegarder.');
  const dest = path.join(outDir, `clutchify-pglite-${stamp}`);
  cpSync(src, dest, { recursive: true });
  rotate('clutchify-pglite-');
  console.log(`Sauvegarde PGlite : ${dest}`);
} else {
  const url = new URL(config.DATABASE_URL);
  const file = path.join(outDir, `clutchify-${stamp}.dump`);
  const env = {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.replace(/^\//, ''),
    ...(config.DATABASE_SSL ? { PGSSLMODE: 'require' } : {}),
  };
  await new Promise<void>((resolve, reject) => {
    const p = spawn('pg_dump', ['--format=custom', '--no-owner', `--file=${file}`], { env, stdio: 'inherit' });
    p.on('error', (e) => reject(new Error(`pg_dump introuvable ou en échec : ${e.message}`)));
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump a échoué (code ${code})`))));
  });
  rotate('clutchify-');
  console.log(`Sauvegarde PostgreSQL : ${file}`);
}
