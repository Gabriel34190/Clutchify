import { GameUnavailableError, PlayerNotFoundError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';

export const GAME_NAME = 'League of Legends';

/** Riot-specific error mapping, then the shared one. */
export function toLolError(e: unknown, log: Logger, step: 'account' | 'summoner' | 'other'): Error {
  if (e instanceof HttpError && e.kind === 'http') {
    if (e.status === 404 && step === 'account') return new PlayerNotFoundError('Riot ID introuvable. Vérifie le pseudo et le tag (ex. `Faker#KR1`).');
    if (e.status === 404 && step === 'summoner') {
      return new PlayerNotFoundError('Ce compte Riot n’a pas de profil League of Legends sur ce serveur. Essaie une autre région.');
    }
    if (e.status === 401 || e.status === 403) {
      // Development keys expire every 24 h: the most common cause.
      log.error({ status: e.status }, 'RIOT_API_KEY refusée (clé de développement expirée ?)');
      return new GameUnavailableError('Les statistiques League of Legends sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, e, log);
}
