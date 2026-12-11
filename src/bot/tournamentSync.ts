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

export function tournamentFilePaths(directory: string, guildId: string, tournament: { id: string; name: string }) {
  const base = path.join(directory, guildId, `${slugify(tournament.name)}-${tournament.id.slice(0, 8)}`);
  return { csv: `${base}.csv`, json: `${base}.json` };
}

/** Atomic write: a crash mid-write never leaves a truncated file. */
async function writeAtomic(file: string, content: string): Promise<void> {
  const temporaryFile = `${file}.${process.pid}.tmp`;
  await writeFile(temporaryFile, content, 'utf8');
  await rename(temporaryFile, file);
}

/**
 * Writes (or rewrites) the tournament's CSV + JSON files in TOURNAMENT_FILES_DIR.
 * Called at start and after every change, so the files always mirror the database.
 */
export async function writeTournamentFiles(context: AppContext, guildId: string, tournamentId: string): Promise<{ csv: string; json: string } | null> {
  const directory = context.config.TOURNAMENT_FILES_DIR;
  if (!directory) return null;
  const snapshot = await tournamentSnapshot(context.db, guildId, tournamentId);
  const files = tournamentFilePaths(directory, guildId, { id: tournamentId, name: snapshot.tournament.name });
  await mkdir(path.dirname(files.csv), { recursive: true });
  await writeAtomic(files.json, JSON.stringify(snapshot, null, 2));
  await writeAtomic(files.csv, snapshotToCsv(snapshot));
  return files;
}

/** Everything to do after a tournament changed: public card + files. Never throws. */
export async function tournamentChanged(context: AppContext, guildId: string, tournamentId: string): Promise<void> {
  await refreshTournamentInfo(context, tournamentId);
  await writeTournamentFiles(context, guildId, tournamentId).catch((error: unknown) => context.logger.warn({ err: error, tournamentId }, 'tournament files not written'));
}

/** Removes every tournament file of a guild (server reset, or 30 days after the bot left). */
export async function deleteTournamentFiles(context: AppContext, guildId: string): Promise<void> {
  const directory = context.config.TOURNAMENT_FILES_DIR;
  if (!directory || !/^\d{5,25}$/.test(guildId)) return;
  await rm(path.join(directory, guildId), { recursive: true, force: true }).catch((error: unknown) => context.logger.warn({ err: error, guildId }, 'tournament files not deleted'));
}
