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
    .transform((v) => v.trim().toLowerCase())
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
  const r = readGameConfig(schema, env);
  if (!r.ok) return r;
  const v = r.value;
  return {
    ok: true,
    value: { enabled: v.LOL_ENABLED, apiKey: v.RIOT_API_KEY, defaultPlatform: v.LOL_DEFAULT_PLATFORM as Platform, rateLimits: v.RIOT_RATE_LIMITS },
  };
}
