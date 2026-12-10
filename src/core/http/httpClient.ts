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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry-After (seconds or HTTP date) or X-RateLimit-Reset (seconds), in ms. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | undefined {
  const ra = headers.get('retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const date = Date.parse(ra);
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

  constructor(private readonly opts: HttpClientOptions) {
    this.timeoutMs = opts.timeoutMs ?? 8_000;
    this.maxRetryWaitMs = opts.maxRetryWaitMs ?? 3_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get provider(): string {
    return this.opts.provider;
  }

  /** GET a JSON document. `path` is appended to the base URL; query values are encoded. */
  async getJson<T = unknown>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(this.opts.baseUrl.replace(/\/$/, '') + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const href = url.toString();

    for (let attempt = 0; ; attempt++) {
      try {
        await this.opts.limiter?.acquire();
      } catch (e) {
        if (e instanceof RateLimitExceededError) throw new HttpError('rate_limited', 429, href, undefined, e.retryAfterMs);
        throw e;
      }

      let res: Response;
      try {
        res = await this.fetchImpl(href, {
          headers: { Accept: 'application/json', ...this.opts.headers },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (e) {
        const kind: HttpFailure = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError' ? 'timeout' : 'network';
        if (attempt === 0) {
          await sleep(300);
          continue;
        }
        throw new HttpError(kind, 0, href);
      }

      if (res.ok) return (await res.json()) as T;

      const body = await res.json().catch(() => undefined);
      if (res.status === 429) {
        const wait = retryAfterMs(res.headers);
        if (attempt === 0 && wait !== undefined && wait <= this.maxRetryWaitMs) {
          await sleep(wait);
          continue;
        }
        throw new HttpError('rate_limited', 429, href, body, wait);
      }
      if (res.status >= 500 && attempt === 0) {
        await sleep(500);
        continue;
      }
      throw new HttpError('http', res.status, href, body);
    }
  }
}
