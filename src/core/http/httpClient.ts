import { ProviderRateLimiter, RateLimitExceededError } from './rateLimiter.js';

/**
 * Shared JSON-over-HTTP client for the game APIs: timeout, provider rate limit, one retry
 * on transient failures, and typed errors. API keys travel in headers only, never in URLs,
 * so URLs can be logged safely.
 */
export type HttpFailure = 'timeout' | 'network' | 'rate_limited' | 'http';

export class HttpError extends Error {
  constructor(
    public readonly kind: HttpFailure,
    public readonly status: number,
    public readonly url: string,
    public readonly body?: unknown,
    public readonly retryAfterMs?: number,
  ) {
    super(`${kind}${status ? ` ${status}` : ''} on ${url}`);
    this.name = 'HttpError';
  }
}

export interface HttpClientOptions {
  /** Provider name, used in logs (e.g. "riot", "faceit"). */
  provider: string;
  baseUrl: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  limiter?: ProviderRateLimiter;
  /** Longest server-requested wait (Retry-After) we accept before retrying once. */
  maxRetryWaitMs?: number;
  fetchImpl?: typeof fetch;
}

const sleep = (durationMs: number) => new Promise((resolve) => setTimeout(resolve, durationMs));

/** Retry-After (seconds or HTTP date) or X-RateLimit-Reset (seconds), in ms. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | undefined {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, date - now);
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) {
    // Some APIs send a delay in seconds, others an epoch timestamp.
    return reset > 1e9 ? Math.max(0, reset * 1000 - now) : reset * 1000;
  }
  return undefined;
}

export class HttpClient {
  private readonly timeoutMs: number;
  private readonly maxRetryWaitMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.maxRetryWaitMs = options.maxRetryWaitMs ?? 3_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get provider(): string {
    return this.options.provider;
  }

  /** GET a JSON document. `path` is appended to the base URL; query values are encoded. */
  async getJson<T = unknown>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(this.options.baseUrl.replace(/\/$/, '') + path);
    for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(name, String(value));
    const href = url.toString();

    for (let attempt = 0; ; attempt++) {
      try {
        await this.options.limiter?.acquire();
      } catch (error) {
        if (error instanceof RateLimitExceededError) throw new HttpError('rate_limited', 429, href, undefined, error.retryAfterMs);
        throw error;
      }

      let response: Response;
      try {
        response = await this.fetchImpl(href, {
          headers: { Accept: 'application/json', ...this.options.headers },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        const kind: HttpFailure = (error as Error)?.name === 'TimeoutError' || (error as Error)?.name === 'AbortError' ? 'timeout' : 'network';
        if (attempt === 0) {
          await sleep(300);
          continue;
        }
        throw new HttpError(kind, 0, href);
      }

      if (response.ok) return (await response.json()) as T;

      const body = await response.json().catch(() => undefined);
      if (response.status === 429) {
        const wait = retryAfterMs(response.headers);
        if (attempt === 0 && wait !== undefined && wait <= this.maxRetryWaitMs) {
          await sleep(wait);
          continue;
        }
        throw new HttpError('rate_limited', 429, href, body, wait);
      }
      if (response.status >= 500 && attempt === 0) {
        await sleep(500);
        continue;
      }
      throw new HttpError('http', response.status, href, body);
    }
  }
}
