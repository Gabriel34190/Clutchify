import { TtlCache } from '../../../core/cache/ttlCache.js';
import { fmt } from '../../../core/games/statsEmbed.js';
import type { PlayerStats, StatsSection } from '../../../core/games/types.js';
import type { Logger } from '../../../lib/logger.js';
import type { AccountType, FortniteApiClient, TimeWindow } from '../api/fortniteApiClient.js';
import type { FnStats } from '../api/types.js';
import { GAME_NAME, toFortniteError } from '../errors.js';

export const FORTNITE_COLOR = 0x9d4dbb;
const TTL = 5 * 60 * 1000;

export interface FortniteQuery {
  name: string;
  accountType: AccountType;
  timeWindow: TimeWindow;
}

const PLATFORM_LABELS: Record<AccountType, string> = { epic: 'Epic Games', psn: 'PlayStation', xbl: 'Xbox' };

/** Win rate computed from wins / matches (both returned by the API), not estimated. */
function winRate(s: FnStats): string | undefined {
  return s.wins !== undefined && s.matches ? fmt.pct((s.wins / s.matches) * 100) : undefined;
}

function overallLines(s: FnStats): { label: string; value: string }[] {
  const lines: { label: string; value: string }[] = [];
  const add = (label: string, v: string | undefined) => v !== undefined && lines.push({ label, value: v });
  add('Matchs', s.matches !== undefined ? fmt.int(s.matches) : undefined);
  add('Victoires (Top 1)', s.wins !== undefined ? fmt.int(s.wins) : undefined);
  add('Taux de victoire', winRate(s));
  add('Éliminations', s.kills !== undefined ? fmt.int(s.kills) : undefined);
  add('K/D', s.kd !== undefined ? fmt.dec(s.kd) : undefined);
  add('Élim. / match', s.killsPerMatch !== undefined ? fmt.dec(s.killsPerMatch) : undefined);
  add('Top 10', s.top10 !== undefined ? fmt.int(s.top10) : undefined);
  add('Temps de jeu', s.minutesPlayed !== undefined ? fmt.hours(s.minutesPlayed) : undefined);
  return lines;
}

function modeLines(s: FnStats | null | undefined): { label: string; value: string }[] {
  if (!s || !s.matches) return [];
  return [
    { label: 'Victoires', value: `${fmt.int(s.wins ?? 0)} / ${fmt.int(s.matches)} matchs` },
    ...(s.kd !== undefined ? [{ label: 'K/D', value: fmt.dec(s.kd) }] : []),
  ];
}

export class FortniteStatsService {
  private readonly cache = new TtlCache<PlayerStats>(300);

  constructor(
    private readonly api: FortniteApiClient,
    private readonly log: Logger,
  ) {}

  getPlayerStats(q: FortniteQuery): Promise<PlayerStats> {
    const key = `${q.accountType}:${q.name.toLowerCase()}:${q.timeWindow}`;
    return this.cache.getOrLoad(key, TTL, () => this.load(q)).catch((e) => Promise.reject(toFortniteError(e, this.log)));
  }

  private async load(q: FortniteQuery): Promise<PlayerStats> {
    const data = await this.api.getBrStats(q.name, q.accountType, q.timeWindow);
    const all = data.stats.all;
    const sections: StatsSection[] = [];

    const overall = all?.overall ? overallLines(all.overall) : [];
    if (overall.length) sections.push({ title: q.timeWindow === 'season' ? 'Saison en cours' : 'Carrière', lines: overall });
    for (const [mode, title] of [
      ['solo', 'Solo'],
      ['duo', 'Duo'],
      ['squad', 'Section'],
    ] as const) {
      const lines = modeLines(all?.[mode]);
      if (lines.length) sections.push({ title, lines, inline: true });
    }

    return {
      game: { id: 'fortnite', name: GAME_NAME, color: FORTNITE_COLOR, emoji: '🪂' },
      player: {
        name: data.account.name,
        subtitle: [
          `Compte ${PLATFORM_LABELS[q.accountType]}`,
          data.battlePass ? `Passe de combat : niveau ${data.battlePass.level}` : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
      },
      sections,
      source: { name: 'fortnite-api.com', official: false },
    };
  }
}
