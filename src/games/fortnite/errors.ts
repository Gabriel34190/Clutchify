/**
 * File: errors.ts
 * Description: Error handling of the Fortnite module.
 * Responsibilities:
 * - Tell private stats from a refused key: fortnite-api.com answers 403 for both, and only
 *   the error text ({ status, error }) differs.
 * - Turn API failures into user-facing errors, then fall back to the shared game error mapping.
 */
import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';

export const GAME_NAME = 'Fortnite';

export function toFortniteError(error: unknown, log: Logger): Error {
  if (error instanceof HttpError && error.kind === 'http') {
    const message = String((error.body as { error?: unknown } | undefined)?.error ?? '').toLowerCase();
    if (error.status === 404) return new PlayerNotFoundError('Compte Fortnite introuvable. Vérifie le pseudo et la plateforme (Epic, PlayStation, Xbox).');
    if (error.status === 403 && /public|private|privé/.test(message)) {
      return new StatsUnavailableError('Les statistiques de ce joueur sont privées. Il peut les rendre publiques dans les paramètres de confidentialité de son compte Fortnite.');
    }
    if (error.status === 401 || error.status === 403) {
      log.error({ status: error.status, error: message }, 'FORTNITE_API_KEY refusée');
      return new GameUnavailableError('Les statistiques Fortnite sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, error, log);
}
