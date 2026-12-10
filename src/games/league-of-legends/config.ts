import { z } from 'zod';
import { enabledFlag, optionalSecret, readGameConfig, type ConfigResult } from '../../core/games/config.js';
import { rateLimitsSchema } from '../../core/games/rateLimitsSchema.js';
import { isPlatform, type Platform } from './utils/regions.js';

/**
 * League of Legends module settings (all optional except the key):
 * - LOL_ENABLED: "false" turns the module off.
 * - RIOT_API_KEY: key from developer.riotgames.com (sent in the X-Riot-Token header).
 * - LOL_DEFAULT_PLATFORM: server used when the command doesn't say (euw1 by default).
 * - RIOT_RATE_LIMITS: the key's limits, "count/seconds" separated by commas. Default =
 *   development/personal key limits (20 per second, 100 per 2 minutes).
 */
const schema = z.object({
  LOL_ENABLED: enabledFlag,
  RIOT_API_KEY: optionalSecret,
  LOL_DEFAULT_PLATFORM: z
    .string()
    .default('euw1')
    .transform((value) => value.trim().toLowerCase())
    .refine(isPlatform, 'serveur inconnu (ex. euw1, na1, kr)'),
  RIOT_RATE_LIMITS: rateLimitsSchema('20/1,100/120'),
});

export interface LolConfig {
  enabled: boolean;
  apiKey: string;
  defaultPlatform: Platform;
  rateLimits: { max: number; windowMs: number }[];
}

export function readLolConfig(env: NodeJS.ProcessEnv): ConfigResult<LolConfig> {
  const result = readGameConfig(schema, env);
  if (!result.ok) return result;
  const settings = result.value;
  return {
    ok: true,
    value: { enabled: settings.LOL_ENABLED, apiKey: settings.RIOT_API_KEY, defaultPlatform: settings.LOL_DEFAULT_PLATFORM as Platform, rateLimits: settings.RIOT_RATE_LIMITS },
  };
}
