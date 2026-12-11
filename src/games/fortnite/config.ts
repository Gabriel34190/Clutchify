/**
 * File: config.ts
 * Description: Configuration of the Fortnite module, read from its own environment variables.
 * Responsibilities:
 * - FORTNITE_ENABLED: "false" turns the module off.
 * - FORTNITE_API_KEY: key from dash.fortnite-api.com (login with Discord).
 * - FORTNITE_API_RATE_LIMITS: limits are not published; modest default, 429s are honoured.
 */
import { z } from 'zod';
import { enabledFlag, optionalSecret, readGameConfig, type ConfigResult } from '../../core/games/config.js';
import { rateLimitsSchema } from '../../core/games/rateLimitsSchema.js';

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
  const result = readGameConfig(schema, env);
  if (!result.ok) return result;
  const settings = result.value;
  return { ok: true, value: { enabled: settings.FORTNITE_ENABLED, apiKey: settings.FORTNITE_API_KEY, rateLimits: settings.FORTNITE_API_RATE_LIMITS } };
}
