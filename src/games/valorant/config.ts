import { z } from 'zod';
import { enabledFlag, optionalSecret, readGameConfig, type ConfigResult } from '../../core/games/config.js';
import { rateLimitsSchema } from '../../core/games/rateLimitsSchema.js';

/**
 * VALORANT module settings:
 * - VALORANT_ENABLED: "false" turns the module off.
 * - HENRIKDEV_API_KEY: key from api.henrikdev.xyz/dashboard (unofficial API).
 * - HENRIKDEV_RATE_LIMITS: default = Basic key (30 requests per minute).
 */
const schema = z.object({
  VALORANT_ENABLED: enabledFlag,
  HENRIKDEV_API_KEY: optionalSecret,
  HENRIKDEV_RATE_LIMITS: rateLimitsSchema('30/60'),
});

export interface ValorantConfig {
  enabled: boolean;
  apiKey: string;
  rateLimits: { max: number; windowMs: number }[];
}

export function readValorantConfig(env: NodeJS.ProcessEnv): ConfigResult<ValorantConfig> {
  const r = readGameConfig(schema, env);
  if (!r.ok) return r;
  return { ok: true, value: { enabled: r.value.VALORANT_ENABLED, apiKey: r.value.HENRIKDEV_API_KEY, rateLimits: r.value.HENRIKDEV_RATE_LIMITS } };
}
