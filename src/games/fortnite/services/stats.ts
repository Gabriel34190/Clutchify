/**
 * File: stats.ts
 * Description: Retrieval and normalisation of a Fortnite player's Battle Royale stats.
 * Responsibilities:
 * - Fetch the stats for the requested account type and time window.
 * - Build the overall section and the Solo / Duo / Squad sections from returned values only.
 * - Cache results for a few minutes.
 */
import { TtlCache } from '../../../core/cache/ttlCache.js';
import { formatStat } from '../../../core/games/statsEmbed.js';
import type { PlayerStats, StatsSection } from '../../../core/games/types.js';
import type { Logger } from '../../../lib/logger.js';
import type { AccountType, FortniteApiClient, TimeWindow } from '../api/fortniteApiClient.js';
import type { FortniteStatBlock } from '../api/types.js';
import { GAME_NAME, toFortniteError } from '../errors.js';

export const FORTNITE_COLOR = 0x9d4dbb;
const CACHE_TTL_MS = 5 * 60 * 1000;

export interface FortniteQuery {
  name: string;
  accountType: AccountType;
  timeWindow: TimeWindow;
}

type StatLine = { label: string; value: string };

const PLATFORM_LABELS: Record<AccountType, string> = { epic: 'Epic Games', psn: 'PlayStation', xbl: 'Xbox' };
const MODE_TITLES = [
  ['solo', 'Solo'],
  ['duo', 'Duo'],
  ['squad', 'Section'],
] as const;

/** Win rate computed from wins / matches (both returned by the API), never estimated. */
function winRate(block: FortniteStatBlock): string | undefined {
  return block.wins !== undefined && block.matches ? formatStat.percent((block.wins / block.matches) * 100) : undefined;
}

function overallLines(block: FortniteStatBlock): StatLine[] {
  const candidates: [string, string | undefined][] = [
    ['Matchs', block.matches !== undefined ? formatStat.integer(block.matches) : undefined],
    ['Victoires (Top 1)', block.wins !== undefined ? formatStat.integer(block.wins) : undefined],
    ['Taux de victoire', winRate(block)],
    ['Éliminations', block.kills !== undefined ? formatStat.integer(block.kills) : undefined],
    ['K/D', block.kd !== undefined ? formatStat.decimal(block.kd) : undefined],
    ['Élim. / match', block.killsPerMatch !== undefined ? formatStat.decimal(block.killsPerMatch) : undefined],
    ['Top 10', block.top10 !== undefined ? formatStat.integer(block.top10) : undefined],
    ['Temps de jeu', block.minutesPlayed !== undefined ? formatStat.hours(block.minutesPlayed) : undefined],
  ];
  return candidates.flatMap(([label, value]) => (value === undefined ? [] : [{ label, value }]));
}

function modeLines(block: FortniteStatBlock | null | undefined): StatLine[] {
  if (!block || !block.matches) return [];
  return [
    { label: 'Victoires', value: `${formatStat.integer(block.wins ?? 0)} / ${formatStat.integer(block.matches)} matchs` },
    ...(block.kd !== undefined ? [{ label: 'K/D', value: formatStat.decimal(block.kd) }] : []),
  ];
}

export class FortniteStatsService {
  private readonly cache = new TtlCache<PlayerStats>(300);

  constructor(
    private readonly api: FortniteApiClient,
    private readonly log: Logger,
  ) {}

  getPlayerStats(query: FortniteQuery): Promise<PlayerStats> {
    const cacheKey = `${query.accountType}:${query.name.toLowerCase()}:${query.timeWindow}`;
    return this.cache.getOrLoad(cacheKey, CACHE_TTL_MS, () => this.load(query)).catch((error) => Promise.reject(toFortniteError(error, this.log)));
  }

  private async load(query: FortniteQuery): Promise<PlayerStats> {
    const data = await this.api.getBrStats(query.name, query.accountType, query.timeWindow);
    const allInputs = data.stats.all;
    const sections: StatsSection[] = [];

    const overall = allInputs?.overall ? overallLines(allInputs.overall) : [];
    if (overall.length) sections.push({ title: query.timeWindow === 'season' ? 'Saison en cours' : 'Carrière', lines: overall });
    for (const [mode, title] of MODE_TITLES) {
      const lines = modeLines(allInputs?.[mode]);
      if (lines.length) sections.push({ title, lines, inline: true });
    }

    const subtitleParts = [`Compte ${PLATFORM_LABELS[query.accountType]}`, data.battlePass ? `Passe de combat : niveau ${data.battlePass.level}` : undefined];
    return {
      game: { id: 'fortnite', name: GAME_NAME, color: FORTNITE_COLOR, emoji: '🪂' },
      player: { name: data.account.name, subtitle: subtitleParts.filter(Boolean).join(' · ') },
      sections,
      source: { name: 'fortnite-api.com', official: false },
    };
  }
}
