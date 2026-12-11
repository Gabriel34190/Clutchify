/**
 * File: config.ts
 * Description: Configuration of the VALORANT module, read from its own environment variables.
 * Responsibilities:
 * - VALORANT_ENABLED: "false" turns the module off.
 * - HENRIKDEV_API_KEY: key from api.henrikdev.xyz/dashboard (unofficial API).
 * - HENRIKDEV_RATE_LIMITS: outgoing limits; default = Basic key (30 requests per minute).
 */
import { z } from 'zod';
import { enabledFlag, optionalSecret, readGameConfig, type ConfigResult } from '../../core/games/config.js';
import { rateLimitsSchema } from '../../core/games/rateLimitsSchema.js';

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
  const result = readGameConfig(schema, env);
  if (!result.ok) return result;
  const settings = result.value;
  return { ok: true, value: { enabled: settings.VALORANT_ENABLED, apiKey: settings.HENRIKDEV_API_KEY, rateLimits: settings.HENRIKDEV_RATE_LIMITS } };
}
