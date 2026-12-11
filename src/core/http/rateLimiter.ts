/**
 * Outgoing request limiter for one API provider (Riot, FACEIT…). Several sliding windows
 * can apply at once (e.g. 20 req / 1 s AND 100 req / 2 min). `acquire()` waits for a free
 * slot, or fails fast when the wait would exceed `maxWaitMs`: a Discord user should get a
 * "try again later" quickly rather than a hanging command.
 */
export interface RateWindow {
  max: number;
  windowMs: number;
}

export class RateLimitExceededError extends Error {
  constructor(public readonly retryAfterMs: number) {
    super(`rate limit reached, retry in ${retryAfterMs} ms`);
    this.name = 'RateLimitExceededError';
  }
}

export class ProviderRateLimiter {
  private readonly hits: number[][];
  /** Requests waiting for a slot are served one after the other, in order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly windows: RateWindow[],
    private readonly maxWaitMs = 5_000,
    private readonly now: () => number = Date.now,
    private readonly sleep: (durationMs: number) => Promise<void> = (durationMs) => new Promise((resolve) => setTimeout(resolve, durationMs)),
  ) {
    this.hits = windows.map(() => []);
  }

  /** Ms to wait before a request is allowed (0 = now). */
  waitTime(currentTime = this.now()): number {
    let wait = 0;
    this.windows.forEach((rateWindow, windowIndex) => {
      const hits = this.hits[windowIndex]!;
      while (hits.length > 0 && hits[0]! <= currentTime - rateWindow.windowMs) hits.shift();
      if (hits.length >= rateWindow.max) wait = Math.max(wait, hits[0]! + rateWindow.windowMs - currentTime);
    });
    return wait;
  }

  acquire(): Promise<void> {
    const run = this.queue.then(async () => {
      const wait = this.waitTime();
      if (wait > this.maxWaitMs) throw new RateLimitExceededError(wait);
      if (wait > 0) await this.sleep(wait);
      const hitAt = this.now();
      this.hits.forEach((windowHits) => windowHits.push(hitAt));
    });
    // A rejected request must not block the ones behind it.
    this.queue = run.catch(() => undefined);
    return run;
  }
}
