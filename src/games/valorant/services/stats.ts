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
const TTL = 3 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  getPlayerStats(q: ValorantQuery): Promise<PlayerStats> {
    const key = `${q.id.name}#${q.id.tag}:${q.platform}:${q.region ?? ''}`.toLowerCase();
    return this.cache.getOrLoad(key, TTL, () => this.load(q)).catch((e) => Promise.reject(toValorantError(e, this.log)));
  }

  private async load(q: ValorantQuery): Promise<PlayerStats> {
    const account = await this.henrik.getAccount(q.id.name, q.id.tag);
    const accountRegion = account.region?.toLowerCase();
    const region = q.region ?? (accountRegion && isAffinity(accountRegion) ? accountRegion : undefined);

    let mmr: HenrikMmr | undefined;
    if (region) {
      mmr = await this.henrik.getMmr(region, q.platform, account.name, account.tag).catch((e) => {
        // 25 = no MMR data (never played ranked): show the account without a rank.
        if (henrikErrorCode(e) === 25) return undefined;
        throw e;
      });
    }
    return this.normalise(account, mmr, region, q.platform);
  }

  private normalise(account: HenrikAccount, mmr: HenrikMmr | undefined, region: Affinity | undefined, platform: ValorantPlatform): PlayerStats {
    const sections: StatsSection[] = [];
    const cur = mmr?.current;
    const ranked = cur && cur.tier.id > 0;

    if (cur && ranked) {
      const change = cur.last_change;
      sections.push({
        title: 'Compétitif',
        inline: true,
        lines: [
          { label: 'Rang', value: cur.tier.name },
          { label: 'RR', value: `${cur.rr} / 100` },
          { label: 'Dernière partie', value: `${change > 0 ? '+' : ''}${change} RR` },
        ],
      });
    }
    if (mmr?.peak && mmr.peak.tier.id > 0) {
      sections.push({
        title: 'Meilleur rang',
        inline: true,
        lines: [
          { label: 'Rang', value: mmr.peak.tier.name },
          ...(mmr.peak.season?.short ? [{ label: 'Saison', value: mmr.peak.season.short }] : []),
        ],
      });
    }

    let rankLabel: string;
    if (!region) rankLabel = 'Région inconnue : précise l’option région';
    else if (ranked) rankLabel = cur!.tier.name;
    else if (cur && cur.games_needed_for_rating > 0) rankLabel = `Non classé (encore ${cur.games_needed_for_rating} partie(s) de placement)`;
    else rankLabel = 'Non classé';

    return {
      game: { id: 'valorant', name: GAME_NAME, color: VALORANT_COLOR, emoji: '🎯' },
      player: {
        name: `${account.name}#${account.tag}`,
        level: account.account_level,
        avatarUrl: account.card && UUID.test(account.card) ? `https://media.valorant-api.com/playercards/${account.card}/smallart.png` : undefined,
        subtitle: [region && `Région : ${AFFINITIES[region]}`, platform === 'console' ? 'Console' : 'PC'].filter(Boolean).join(' · '),
      },
      rank: { label: rankLabel, detail: ranked ? `${cur!.rr} RR` : undefined },
      sections,
      source: { name: 'HenrikDev API', official: false, disclaimer: RIOT_DISCLAIMER },
    };
  }
}

