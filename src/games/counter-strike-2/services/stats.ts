import { TtlCache } from '../../../core/cache/ttlCache.js';
import { StatsUnavailableError } from '../../../core/games/errors.js';
import { fmt } from '../../../core/games/statsEmbed.js';
import type { PlayerStats, StatsSection } from '../../../core/games/types.js';
import type { Logger } from '../../../lib/logger.js';
import { FACEIT_GAME_ID, type FaceitClient } from '../api/faceitClient.js';
import type { FaceitPlayer } from '../api/types.js';
import { GAME_NAME, toCs2Error } from '../errors.js';
import type { PlayerQuery } from '../utils/playerQuery.js';

export const CS2_COLOR = 0xff5500;
const TTL = 3 * 60 * 1000;

/**
 * FACEIT "lifetime" keys we know how to display. The API documents `lifetime` as a free-form
 * object, so each key is optional: missing keys are skipped, never guessed.
 */
const LIFETIME: { key: string; label: string; format: (n: number) => string }[] = [
  { key: 'Matches', label: 'Matchs', format: fmt.int },
  { key: 'Wins', label: 'Victoires', format: fmt.int },
  { key: 'Win Rate %', label: 'Taux de victoire', format: (n) => fmt.pct(n, 0) },
  { key: 'Average K/D Ratio', label: 'K/D moyen', format: (n) => fmt.dec(n) },
  { key: 'Average Headshots %', label: 'Headshots', format: (n) => fmt.pct(n, 0) },
  { key: 'Longest Win Streak', label: 'Plus longue série', format: fmt.int },
  { key: 'Current Win Streak', label: 'Série en cours', format: fmt.int },
];

function num(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** "Recent Results" is a list of "1" (win) / "0" (loss), most recent first. */
function recentForm(v: unknown): string | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const marks = v.map((r) => (String(r) === '1' ? '🟩' : String(r) === '0' ? '🟥' : undefined));
  return marks.every(Boolean) ? marks.join('') : undefined;
}

export class Cs2StatsService {
  private readonly cache = new TtlCache<PlayerStats>(300);

  constructor(
    private readonly faceit: FaceitClient,
    private readonly log: Logger,
  ) {}

  async getPlayerStats(q: PlayerQuery): Promise<PlayerStats> {
    const key = q.kind === 'steam' ? `steam:${q.steamId64}` : `nick:${q.nickname.toLowerCase()}`;
    return this.cache.getOrLoad(key, TTL, () => this.load(q)).catch((e) => Promise.reject(toCs2Error(e, this.log)));
  }

  private async load(q: PlayerQuery): Promise<PlayerStats> {
    const player: FaceitPlayer = q.kind === 'steam' ? await this.faceit.getPlayerBySteamId(q.steamId64) : await this.faceit.getPlayerByNickname(q.nickname);
    const cs2 = player.games?.[FACEIT_GAME_ID];
    if (!cs2) throw new StatsUnavailableError(`**${player.nickname}** n’a pas de profil CS2 sur FACEIT.`);

    const stats = await this.faceit.getPlayerStats(player.player_id).catch((e) => {
      // A FACEIT profile without CS2 matches has no stats document: show the profile anyway.
      if (e?.status === 404) return undefined;
      throw e;
    });

    const sections: StatsSection[] = [];
    const lifetime = stats?.lifetime ?? {};
    const lines = LIFETIME.flatMap((f) => {
      const n = num(lifetime[f.key]);
      return n === undefined ? [] : [{ label: f.label, value: f.format(n) }];
    });
    const form = recentForm(lifetime['Recent Results']);
    if (form) lines.push({ label: 'Derniers matchs', value: form });
    if (lines.length) sections.push({ title: 'Statistiques FACEIT (carrière)', lines });

    const elo = cs2.faceit_elo;
    const level = cs2.skill_level;
    return {
      game: { id: 'counter-strike-2', name: GAME_NAME, color: CS2_COLOR, emoji: '🔫' },
      player: {
        name: player.nickname,
        avatarUrl: player.avatar || undefined,
        profileUrl: player.faceit_url?.replace('{lang}', 'fr'),
        subtitle: [player.country && `Pays : ${player.country.toUpperCase()}`, cs2.region && `Région FACEIT : ${cs2.region}`].filter(Boolean).join(' · ') || undefined,
      },
      rank:
        level !== undefined || elo !== undefined
          ? { label: level !== undefined ? `Niveau FACEIT ${level}` : 'FACEIT', detail: elo !== undefined ? `${fmt.int(elo)} Elo` : undefined }
          : undefined,
      sections,
      source: { name: 'FACEIT Data API', official: true },
    };
  }
}
