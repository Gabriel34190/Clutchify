import { z } from 'zod';

/**
 * Env format for a provider's request limits: "count/seconds" windows separated by commas,
 * e.g. "20/1,100/120" = 20 per second and 100 per 2 minutes.
 */
export function rateLimitsSchema(defaultValue: string) {
  return z
    .string()
    .default(defaultValue)
    .transform((v, ctx) => {
      const windows = v.split(',').map((part) => {
        const [max, secs] = part.trim().split('/').map(Number);
        return { max: max!, windowMs: secs! * 1000 };
      });
      if (windows.some((w) => !Number.isInteger(w.max) || w.max <= 0 || !(w.windowMs > 0))) {
        ctx.addIssue({ code: 'custom', message: 'format attendu "20/1,100/120"' });
        return z.NEVER;
      }
      return windows;
    });
}
