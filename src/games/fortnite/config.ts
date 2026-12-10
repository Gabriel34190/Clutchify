import { z } from 'zod';
import { enabledFlag, optionalSecret, readGameConfig, type ConfigResult } from '../../core/games/config.js';
import { rateLimitsSchema } from '../../core/games/rateLimitsSchema.js';

/**
 * Fortnite module settings:
 * - FORTNITE_ENABLED: "false" turns the module off.
 * - FORTNITE_API_KEY: key from dash.fortnite-api.com (login with Discord).
 * - FORTNITE_API_RATE_LIMITS: limits are not published; modest default, 429s are honoured.
 */
const schema = z.object({
  FORTNITE_ENABLED: enabledFlag,
  FORTNITE_API_KEY: optionalSecret,
  FORTNITE_API_RATE_LIMITS: rateLimitsSchema('3/1,60/60'),
});

export interface FortniteConfig {
  enabled: boolean;
  apiKey: string;
  rateLimits: { max: number; windowMs: number }[];
}

export function readFortniteConfig(env: NodeJS.ProcessEnv): ConfigResult<FortniteConfig> {
  const r = readGameConfig(schema, env);
  if (!r.ok) return r;
  return { ok: true, value: { enabled: r.value.FORTNITE_ENABLED, apiKey: r.value.FORTNITE_API_KEY, rateLimits: r.value.FORTNITE_API_RATE_LIMITS } };
}
