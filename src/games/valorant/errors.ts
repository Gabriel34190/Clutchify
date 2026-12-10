import { GameUnavailableError, PlayerNotFoundError, StatsUnavailableError, toGameError } from '../../core/games/errors.js';
import { HttpError } from '../../core/http/httpClient.js';
import type { Logger } from '../../lib/logger.js';
import type { HenrikErrorBody } from './api/types.js';

export const GAME_NAME = 'VALORANT';

/** HenrikDev error codes (docs "error-codes"): 22 account not found, 23 region not found, 25 no MMR data. */
export function henrikErrorCode(e: unknown): number | undefined {
  if (!(e instanceof HttpError)) return undefined;
  return (e.body as HenrikErrorBody | undefined)?.errors?.[0]?.code;
}

export function toValorantError(e: unknown, log: Logger): Error {
  if (e instanceof HttpError && e.kind === 'http') {
    const code = henrikErrorCode(e);
    if (code === 22 || (e.status === 404 && code === undefined)) return new PlayerNotFoundError('Riot ID VALORANT introuvable. Vérifie le pseudo et le tag.');
    if (code === 23) return new StatsUnavailableError('Région du joueur inconnue : il doit d’abord jouer une partie (par exemple un deathmatch) après la création du compte.');
    if (code === 46) return new GameUnavailableError('Riot a retiré cette donnée : elle n’est plus disponible.');
    if (e.status === 401 || e.status === 403) {
      log.error({ status: e.status }, 'HENRIKDEV_API_KEY refusée');
      return new GameUnavailableError('Les statistiques VALORANT sont temporairement indisponibles (configuration du bot).');
    }
  }
  return toGameError(GAME_NAME, e, log);
}
