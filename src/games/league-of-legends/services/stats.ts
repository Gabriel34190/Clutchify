import { TtlCache } from '../../../core/cache/ttlCache.js';
import { formatStat } from '../../../core/games/statsEmbed.js';
import type { PlayerStats, StatsSection } from '../../../core/games/types.js';
import type { Logger } from '../../../lib/logger.js';
import type { DataDragon } from '../api/dataDragon.js';
import type { RiotClient } from '../api/riotClient.js';
import type { ChampionMastery, LeagueEntry, RiotAccount } from '../api/types.js';
import { GAME_NAME, toLolError } from '../errors.js';
import { QUEUES, rankName, winRatePercent } from '../utils/ranks.js';
import { PLATFORMS, type Platform } from '../utils/regions.js';
import { formatRiotId, type RiotId } from '../utils/riotId.js';

export const LOL_COLOR = 0xc89b3c;
/** Short form of Riot's required notice; the full text is in docs/TERMS.md. */
export const RIOT_DISCLAIMER = 'Clutchify n’est pas approuvé par Riot Games';

const ACCOUNT_TTL = 60 * 60 * 1000;
const STATS_TTL = 3 * 60 * 1000;

/** Fetches and normalises a player's LoL profile: level, ranked queues, top champions. */
export class LolStatsService {
  private readonly accounts = new TtlCache<RiotAccount>(1000);
  private readonly stats = new TtlCache<PlayerStats>(300);

  constructor(
    private readonly riot: RiotClient,
    private readonly dataDragon: DataDragon,
    private readonly log: Logger,
  ) {}

  async getPlayerStats(id: RiotId, platform: Platform): Promise<PlayerStats> {
    const account = await this.accounts
      .getOrLoad(`${id.gameName}#${id.tagLine}`.toLowerCase(), ACCOUNT_TTL, () => this.riot.getAccountByRiotId(platform, id.gameName, id.tagLine))
      .catch((error) => Promise.reject(toLolError(error, this.log, 'account')));

    return this.stats.getOrLoad(`${platform}:${account.puuid}`, STATS_TTL, () => this.load(account, id, platform));
  }

  private async load(account: RiotAccount, id: RiotId, platform: Platform): Promise<PlayerStats> {
    const summoner = await this.riot.getSummoner(platform, account.puuid).catch((error) => Promise.reject(toLolError(error, this.log, 'summoner')));

    // Ranked and mastery are independent: one failing must not hide the other.
    const [leagues, masteries] = await Promise.allSettled([
      this.riot.getLeagueEntries(platform, account.puuid),
      this.riot.getTopMasteries(platform, account.puuid, 3),
    ]);
    if (leagues.status === 'rejected') throw toLolError(leagues.reason, this.log, 'other');
    if (masteries.status === 'rejected') this.log.warn({ err: masteries.reason }, 'maîtrises indisponibles');

    const sections: StatsSection[] = [];
    const ranked = Object.keys(QUEUES)
      .map((queueType) => leagues.value.find((entry) => entry.queueType === queueType))
      .filter((entry): entry is LeagueEntry => Boolean(entry));
    for (const entry of ranked) sections.push(this.queueSection(entry));
    if (masteries.status === 'fulfilled' && masteries.value.length > 0) sections.push(await this.masterySection(masteries.value));

    const solo = ranked.find((entry) => entry.queueType === 'RANKED_SOLO_5x5');
    const iconUrl = await this.dataDragon.profileIconUrl(summoner.profileIconId).catch(() => undefined);
    const name = formatRiotId({ gameName: account.gameName ?? id.gameName, tagLine: account.tagLine ?? id.tagLine });

    return {
      game: { id: 'league-of-legends', name: GAME_NAME, color: LOL_COLOR, emoji: '⚔️' },
      player: { name, level: summoner.summonerLevel, avatarUrl: iconUrl, subtitle: `Serveur ${PLATFORMS[platform].label}` },
      rank: solo
        ? { label: `${rankName(solo)} (Solo/Duo)`, detail: `${solo.leaguePoints} LP` }
        : { label: 'Non classé en Solo/Duo cette saison' },
      sections,
      source: { name: 'Riot Games API', official: true, disclaimer: RIOT_DISCLAIMER },
    };
  }

  private queueSection(entry: LeagueEntry): StatsSection {
    const winRate = winRatePercent(entry.wins, entry.losses);
    return {
      title: QUEUES[entry.queueType] ?? entry.queueType,
      inline: true,
      lines: [
        { label: 'Rang', value: `${rankName(entry)} · ${entry.leaguePoints} LP` },
        { label: 'Victoires', value: formatStat.integer(entry.wins) },
        { label: 'Défaites', value: formatStat.integer(entry.losses) },
        ...(winRate !== undefined ? [{ label: 'Taux de victoire', value: formatStat.percent(winRate) }] : []),
        ...(entry.hotStreak ? [{ label: 'Série', value: '🔥 en série de victoires' }] : []),
      ],
    };
  }

  private async masterySection(masteries: ChampionMastery[]): Promise<StatsSection> {
    const names = await this.dataDragon.championNames().catch((error) => {
      this.log.warn({ err: error }, 'Data Dragon indisponible');
      return new Map<string, string>();
    });
    return {
      title: 'Meilleurs champions (maîtrise)',
      lines: masteries.map((mastery) => ({
        label: names.get(String(mastery.championId)) ?? `Champion n°${mastery.championId}`,
        value: `niv. ${mastery.championLevel} · ${formatStat.integer(mastery.championPoints)} pts`,
      })),
    };
  }
}
