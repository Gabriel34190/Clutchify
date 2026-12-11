import { z } from 'zod';
import { enabledFlag, optionalSecret, readGameConfig, type ConfigResult } from '../../core/games/config.js';
import { rateLimitsSchema } from '../../core/games/rateLimitsSchema.js';

/**
 * Counter-Strike 2 module settings:
 * - CS2_ENABLED: "false" turns the module off.
 * - FACEIT_API_KEY: server-side key from the FACEIT Developer Portal (App Studio).
 * - FACEIT_RATE_LIMITS: "count/seconds" windows. FACEIT does not publish its limits; the
 *   default stays modest and the client also honours 429 responses.
 */
const schema = z.object({
  CS2_ENABLED: enabledFlag,
  FACEIT_API_KEY: optionalSecret,
  FACEIT_RATE_LIMITS: rateLimitsSchema('10/1,300/60'),
});

export interface Cs2Config {
  enabled: boolean;
  faceitApiKey: string;
  rateLimits: { max: number; windowMs: number }[];
}

export function readCs2Config(env: NodeJS.ProcessEnv): ConfigResult<Cs2Config> {
  const result = readGameConfig(schema, env);
  if (!result.ok) return result;
  return { ok: true, value: { enabled: result.value.CS2_ENABLED, faceitApiKey: result.value.FACEIT_API_KEY, rateLimits: result.value.FACEIT_RATE_LIMITS } };
}
