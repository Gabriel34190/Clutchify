import { z } from 'zod';

/**
 * Env format for a provider's request limits: "count/seconds" windows separated by commas,
 * e.g. "20/1,100/120" = 20 per second and 100 per 2 minutes.
 */
export function rateLimitsSchema(defaultValue: string) {
  return z
    .string()
    .default(defaultValue)
    .transform((value, context) => {
      const windows = value.split(',').map((part) => {
        const [max, seconds] = part.trim().split('/').map(Number);
        return { max: max!, windowMs: seconds! * 1000 };
      });
      if (windows.some((rateWindow) => !Number.isInteger(rateWindow.max) || rateWindow.max <= 0 || !(rateWindow.windowMs > 0))) {
        context.addIssue({ code: 'custom', message: 'format attendu "20/1,100/120"' });
        return z.NEVER;
      }
      return windows;
    });
}
