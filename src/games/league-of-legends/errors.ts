import { GameUnavailableError, PlayerNotFoundError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';

export const GAME_NAME = 'League of Legends';

/** Riot-specific error mapping, then the shared one. */
export function toLolError(error: unknown, log: Logger, step: 'account' | 'summoner' | 'other'): Error {
  if (error instanceof HttpError && error.kind === 'http') {
    if (error.status === 404 && step === 'account') return new PlayerNotFoundError('Riot ID introuvable. Vérifie le pseudo et le tag (ex. `Faker#KR1`).');
    if (error.status === 404 && step === 'summoner') {
      return new PlayerNotFoundError('Ce compte Riot n’a pas de profil League of Legends sur ce serveur. Essaie une autre région.');
    }
    if (error.status === 401 || error.status === 403) {
      // Development keys expire every 24 h: the most common cause.
      log.error({ status: error.status }, 'RIOT_API_KEY refusée (clé de développement expirée ?)');
      return new GameUnavailableError('Les statistiques League of Legends sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, error, log);
}
