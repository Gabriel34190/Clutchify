import { GameUnavailableError, PlayerNotFoundError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';

export const GAME_NAME = 'Counter-Strike 2';

/** FACEIT-specific error mapping, then the shared one. */
export function toCs2Error(e: unknown, log: Logger): Error {
  if (e instanceof HttpError && e.kind === 'http') {
    if (e.status === 404) {
      return new PlayerNotFoundError('Joueur introuvable sur FACEIT. Vérifie le pseudo FACEIT (sensible aux majuscules) ou le SteamID64.');
    }
    if (e.status === 401 || e.status === 403) {
      log.error({ status: e.status }, 'FACEIT_API_KEY refusée');
      return new GameUnavailableError('Les statistiques CS2 sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, e, log);
}
