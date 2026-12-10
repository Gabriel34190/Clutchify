import { AppError, NotFoundError, UserError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { HttpError } from '../http/httpClient.js';

/**
 * Errors shared by the game modules. They extend the app's domain errors, so the Discord
 * router already turns them into clear, private messages. Each game maps its own API's
 * specific codes first (see src/games/<game>/errors.ts) and falls back to `toGameError`.
 */
export class GameUnavailableError extends AppError {
  constructor(message: string) {
    super(message, 'GAME_UNAVAILABLE');
  }
}

export class PlayerNotFoundError extends NotFoundError {}

/** The player exists but hides the requested data (private profile, no ranked games…). */
export class StatsUnavailableError extends UserError {}

/** Generic mapping of transport/HTTP failures to user-facing errors, with logging. */
export function toGameError(gameName: string, e: unknown, log: Logger): Error {
  if (e instanceof AppError) return e;
  if (e instanceof HttpError) {
    switch (e.kind) {
      case 'timeout':
      case 'network':
        log.warn({ url: e.url, kind: e.kind }, 'game API unreachable');
        return new GameUnavailableError(`Le service de statistiques ${gameName} ne répond pas. Réessaie dans quelques minutes.`);
      case 'rate_limited': {
        log.warn({ url: e.url, retryAfterMs: e.retryAfterMs }, 'game API rate limited');
        const secs = e.retryAfterMs ? Math.ceil(e.retryAfterMs / 1000) : undefined;
        return new GameUnavailableError(
          `Trop de demandes de statistiques ${gameName} en ce moment. Réessaie ${secs && secs < 120 ? `dans ${secs} s` : 'un peu plus tard'}.`,
        );
      }
      case 'http':
        if (e.status === 404) return new PlayerNotFoundError(`Joueur ${gameName} introuvable. Vérifie l’orthographe et le tag.`);
        if (e.status === 401 || e.status === 403) {
          // Invalid or expired key: an operator problem, never the user's.
          log.error({ url: e.url, status: e.status }, 'game API refused the key');
          return new GameUnavailableError(`Les statistiques ${gameName} sont temporairement indisponibles (configuration du bot).`);
        }
        log.warn({ url: e.url, status: e.status }, 'game API error');
        return new GameUnavailableError(`Le service de statistiques ${gameName} a renvoyé une erreur. Réessaie plus tard.`);
    }
  }
  log.error({ err: e }, 'unexpected game module error');
  return new GameUnavailableError(`Impossible de récupérer les statistiques ${gameName} pour le moment.`);
}
