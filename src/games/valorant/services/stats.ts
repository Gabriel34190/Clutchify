/**
 * File: stats.ts
 * Description: Retrieval and normalisation of a VALORANT player's profile and rank.
 * Responsibilities:
 * - Fetch the account, then the MMR of the account's region (or the region asked for).
 * - Treat "no MMR data" as an unranked player instead of an error.
 * - Build the shared PlayerStats structure from returned values only.
 * - Cache results for a few minutes.
 */
import { TtlCache } from '../../../core/cache/ttlCache.js';
import type { PlayerStats, StatsSection } from '../../../core/games/types.js';
import type { Logger } from '../../../lib/logger.js';
import type { HenrikClient } from '../api/henrikClient.js';
import type { HenrikAccount, HenrikMmr } from '../api/types.js';
import { GAME_NAME, henrikErrorCode, toValorantError } from '../errors.js';
import { AFFINITIES, isAffinity, type Affinity, type ValorantPlatform } from '../utils/regions.js';
import type { RiotId } from '../utils/riotId.js';

export const VALORANT_COLOR = 0xff4655;
export const RIOT_DISCLAIMER = 'Clutchify n’est pas approuvé par Riot Games';
const CACHE_TTL_MS = 3 * 60 * 1000;
const NO_MMR_DATA = 25;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ValorantQuery {
  id: RiotId;
  platform: ValorantPlatform;
  /** Overrides the region reported by the account. */
  region?: Affinity;
}

export class ValorantStatsService {
  private readonly cache = new TtlCache<PlayerStats>(300);

  constructor(
    private readonly henrik: HenrikClient,
    private readonly log: Logger,
  ) {}

  getPlayerStats(query: ValorantQuery): Promise<PlayerStats> {
    const cacheKey = `${query.id.name}#${query.id.tag}:${query.platform}:${query.region ?? ''}`.toLowerCase();
    return this.cache.getOrLoad(cacheKey, CACHE_TTL_MS, () => this.load(query)).catch((error) => Promise.reject(toValorantError(error, this.log)));
  }

  private async load(query: ValorantQuery): Promise<PlayerStats> {
    const account = await this.henrik.getAccount(query.id.name, query.id.tag);
    const accountRegion = account.region?.toLowerCase();
    const region = query.region ?? (accountRegion && isAffinity(accountRegion) ? accountRegion : undefined);

    let mmr: HenrikMmr | undefined;
    if (region) {
      mmr = await this.henrik.getMmr(region, query.platform, account.name, account.tag).catch((error) => {
        // Never played ranked: show the account without a rank.
        if (henrikErrorCode(error) === NO_MMR_DATA) return undefined;
        throw error;
      });
    }
    return this.normalise(account, mmr, region, query.platform);
  }

  private normalise(account: HenrikAccount, mmr: HenrikMmr | undefined, region: Affinity | undefined, platform: ValorantPlatform): PlayerStats {
    const sections: StatsSection[] = [];
    const current = mmr?.current;
    const isRanked = current !== undefined && current.tier.id > 0;

    if (current && isRanked) {
      const lastChange = current.last_change;
      sections.push({
        title: 'Compétitif',
        inline: true,
        lines: [
          { label: 'Rang', value: current.tier.name },
          { label: 'RR', value: `${current.rr} / 100` },
          { label: 'Dernière partie', value: `${lastChange > 0 ? '+' : ''}${lastChange} RR` },
        ],
      });
    }
    const peak = mmr?.peak;
    if (peak && peak.tier.id > 0) {
      sections.push({
        title: 'Meilleur rang',
        inline: true,
        lines: [{ label: 'Rang', value: peak.tier.name }, ...(peak.season?.short ? [{ label: 'Saison', value: peak.season.short }] : [])],
      });
    }

    return {
      game: { id: 'valorant', name: GAME_NAME, color: VALORANT_COLOR, emoji: '🎯' },
      player: {
        name: `${account.name}#${account.tag}`,
        level: account.account_level,
        avatarUrl: account.card && UUID_PATTERN.test(account.card) ? `https://media.valorant-api.com/playercards/${account.card}/smallart.png` : undefined,
        subtitle: [region && `Région : ${AFFINITIES[region]}`, platform === 'console' ? 'Console' : 'PC'].filter(Boolean).join(' · '),
      },
      rank: { label: rankLabel(current, isRanked, region), detail: isRanked ? `${current!.rr} RR` : undefined },
      sections,
      source: { name: 'HenrikDev API', official: false, disclaimer: RIOT_DISCLAIMER },
    };
  }
}

function rankLabel(current: HenrikMmr['current'] | undefined, isRanked: boolean, region: Affinity | undefined): string {
  if (!region) return 'Région inconnue : précise l’option région';
  if (isRanked) return current!.tier.name;
  if (current && current.games_needed_for_rating > 0) return `Non classé (encore ${current.games_needed_for_rating} partie(s) de placement)`;
  return 'Non classé';
}
