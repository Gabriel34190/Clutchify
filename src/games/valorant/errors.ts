/**
 * File: errors.ts
 * Description: Error handling of the VALORANT module.
 * Responsibilities:
 * - Read HenrikDev error codes (22 account not found, 23 region not found, 25 no MMR data,
 *   46 removed by Riot) from the error body.
 * - Turn them into user-facing errors, then fall back to the shared game error mapping.
 */
import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';
import type { HenrikErrorBody } from './api/types.js';

export const GAME_NAME = 'VALORANT';

export function henrikErrorCode(error: unknown): number | undefined {
  if (!(error instanceof HttpError)) return undefined;
  return (error.body as HenrikErrorBody | undefined)?.errors?.[0]?.code;
}

export function toValorantError(error: unknown, log: Logger): Error {
  if (error instanceof HttpError && error.kind === 'http') {
    const code = henrikErrorCode(error);
    if (code === 22 || (error.status === 404 && code === undefined)) return new PlayerNotFoundError('Riot ID VALORANT introuvable. Vérifie le pseudo et le tag.');
    if (code === 23) return new StatsUnavailableError('Région du joueur inconnue : il doit d’abord jouer une partie (par exemple un deathmatch) après la création du compte.');
    if (code === 46) return new GameUnavailableError('Riot a retiré cette donnée : elle n’est plus disponible.');
    if (error.status === 401 || error.status === 403) {
      log.error({ status: error.status }, 'HENRIKDEV_API_KEY refusée');
      return new GameUnavailableError('Les statistiques VALORANT sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, error, log);
}
