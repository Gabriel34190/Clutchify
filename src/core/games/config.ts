import { z } from 'zod';
import '../../config/env.js'; // loads .env before any game reads process.env

/**
 * Helpers for game module configuration. Each game declares its own zod schema in
 * src/games/<game>/config.ts; the global config (src/config/env.ts) stays unaware of games,
 * so adding a game never touches a shared file.
 */
export const optionalSecret = z
  .string()
  .default('')
  .transform((value) => value.trim());

/** `<GAME>_ENABLED`: on by default, "false"/"0"/"off"/"no" turns the module off. */
export const enabledFlag = z
  .string()
  .default('true')
  .transform((value) => !['0', 'false', 'off', 'no'].includes(value.trim().toLowerCase()));

export type ConfigResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export function readGameConfig<S extends z.ZodType>(schema: S, env: NodeJS.ProcessEnv): ConfigResult<z.infer<S>> {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ') };
  }
  return { ok: true, value: parsed.data };
}
