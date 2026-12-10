/** Fixed-window limiter per key (user). In-memory: one bot process per shard. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Returns 0 if allowed, otherwise the number of ms to wait. */
  take(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      if (this.hits.size > 10_000) this.sweep(now);
      return 0;
    }
    if (entry.count >= this.max) return entry.reset - now;
    entry.count++;
    return 0;
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.hits) if (entry.reset <= now) this.hits.delete(key);
  }
}

export const commandLimiter = new RateLimiter(6, 10_000);
export const renderLimiter = new RateLimiter(3, 20_000);
