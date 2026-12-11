import { GameUnavailableError, PlayerNotFoundError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';

export const GAME_NAME = 'Counter-Strike 2';

/** FACEIT-specific error mapping, then the shared one. */
export function toCs2Error(error: unknown, log: Logger): Error {
  if (error instanceof HttpError && error.kind === 'http') {
    if (error.status === 404) {
      return new PlayerNotFoundError('Joueur introuvable sur FACEIT. Vérifie le pseudo FACEIT (sensible aux majuscules) ou le SteamID64.');
    }
    if (error.status === 401 || error.status === 403) {
      log.error({ status: error.status }, 'FACEIT_API_KEY refusée');
      return new GameUnavailableError('Les statistiques CS2 sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, error, log);
}
