/** Fixed-window limiter per key (user). In-memory: one bot process per shard. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Returns 0 if allowed, otherwise the number of ms to wait. */
  take(key: string, now = Date.now()): number {
    const h = this.hits.get(key);
    if (!h || h.reset <= now) {
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      if (this.hits.size > 10_000) this.sweep(now);
      return 0;
    }
    if (h.count >= this.max) return h.reset - now;
    h.count++;
    return 0;
  }

  private sweep(now: number): void {
    for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
  }
}

export const commandLimiter = new RateLimiter(6, 10_000);
export const renderLimiter = new RateLimiter(3, 20_000);
