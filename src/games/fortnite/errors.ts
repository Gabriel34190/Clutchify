import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';

export const GAME_NAME = 'Fortnite';

/**
 * fortnite-api.com answers 403 both for an account whose stats are private and for a bad
 * key: the error text tells them apart. The body is { status, error }.
 */
export function toFortniteError(e: unknown, log: Logger): Error {
  if (e instanceof HttpError && e.kind === 'http') {
    const text = String((e.body as { error?: unknown } | undefined)?.error ?? '').toLowerCase();
    if (e.status === 404) return new PlayerNotFoundError('Compte Fortnite introuvable. Vérifie le pseudo et la plateforme (Epic, PlayStation, Xbox).');
    if (e.status === 403 && /public|private|privé/.test(text)) {
      return new StatsUnavailableError(
        'Les statistiques de ce joueur sont privées. Il peut les rendre publiques dans les paramètres de confidentialité de son compte Fortnite.',
      );
    }
    if (e.status === 401 || e.status === 403) {
      log.error({ status: e.status, error: text }, 'FORTNITE_API_KEY refusée');
      return new GameUnavailableError('Les statistiques Fortnite sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, e, log);
}
