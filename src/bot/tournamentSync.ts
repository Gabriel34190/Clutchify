import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { snapshotToCsv, tournamentSnapshot } from '../services/tournamentFiles.js';
import type { AppContext } from './context.js';
import { refreshTournamentInfo } from './views/tournamentView.js';

/** File-system friendly name: "Clutch Cup #2" → "clutch-cup-2". */
export function slugify(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'tournoi'
  );
}

export function tournamentFilePaths(dir: string, guildId: string, tournament: { id: string; name: string }) {
  const base = path.join(dir, guildId, `${slugify(tournament.name)}-${tournament.id.slice(0, 8)}`);
  return { csv: `${base}.csv`, json: `${base}.json` };
}

/** Atomic write: a crash mid-write never leaves a truncated file. */
async function writeAtomic(file: string, content: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, file);
}

/**
 * Writes (or rewrites) the tournament's CSV + JSON files in TOURNAMENT_FILES_DIR.
 * Called at start and after every change, so the files always mirror the database.
 */
export async function writeTournamentFiles(ctx: AppContext, guildId: string, tournamentId: string): Promise<{ csv: string; json: string } | null> {
  const dir = ctx.config.TOURNAMENT_FILES_DIR;
  if (!dir) return null;
  const snap = await tournamentSnapshot(ctx.db, guildId, tournamentId);
  const files = tournamentFilePaths(dir, guildId, { id: tournamentId, name: snap.tournament.name });
  await mkdir(path.dirname(files.csv), { recursive: true });
  await writeAtomic(files.json, JSON.stringify(snap, null, 2));
  await writeAtomic(files.csv, snapshotToCsv(snap));
  return files;
}

/** Everything to do after a tournament changed: public card + files. Never throws. */
export async function tournamentChanged(ctx: AppContext, guildId: string, tournamentId: string): Promise<void> {
  await refreshTournamentInfo(ctx, tournamentId);
  await writeTournamentFiles(ctx, guildId, tournamentId).catch((e: unknown) => ctx.logger.warn({ err: e, tournamentId }, 'tournament files not written'));
}

/** Removes every tournament file of a guild (server reset, or 30 days after the bot left). */
export async function deleteTournamentFiles(ctx: AppContext, guildId: string): Promise<void> {
  const dir = ctx.config.TOURNAMENT_FILES_DIR;
  if (!dir || !/^\d{5,25}$/.test(guildId)) return;
  await rm(path.join(dir, guildId), { recursive: true, force: true }).catch((e: unknown) => ctx.logger.warn({ err: e, guildId }, 'tournament files not deleted'));
}
