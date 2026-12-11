import { TtlCache } from '../../../core/cache/ttlCache.js';
import { HttpClient } from '../../../core/http/httpClient.js';

const CDN = 'https://ddragon.leagueoflegends.com';
const TWELVE_HOURS = 12 * 60 * 60 * 1000;

/**
 * Data Dragon: Riot's public static data CDN (no key). Used to turn champion ids into
 * names and profile icon ids into image URLs. Results are cached for 12 hours.
 */
export class DataDragon {
  private readonly http: HttpClient;
  private readonly cache = new TtlCache<unknown>(10);

  constructor(fetchImpl?: typeof fetch) {
    this.http = new HttpClient({ provider: 'ddragon', baseUrl: CDN, fetchImpl });
  }

  latestVersion(): Promise<string> {
    return this.cache.getOrLoad('version', TWELVE_HOURS, async () => {
      const versions = await this.http.getJson<string[]>('/api/versions.json');
      if (!versions[0]) throw new Error('Data Dragon returned no version');
      return versions[0];
    }) as Promise<string>;
  }

  /** champion numeric id ("103") → localised name ("Ahri"). */
  championNames(): Promise<Map<string, string>> {
    return this.cache.getOrLoad('champions', TWELVE_HOURS, async () => {
      const version = await this.latestVersion();
      const document = await this.http.getJson<{ data: Record<string, { key: string; name: string }> }>(`/cdn/${version}/data/fr_FR/champion.json`);
      return new Map(Object.values(document.data).map((champion) => [champion.key, champion.name]));
    }) as Promise<Map<string, string>>;
  }

  async profileIconUrl(iconId: number): Promise<string> {
    return `${CDN}/cdn/${await this.latestVersion()}/img/profileicon/${iconId}.png`;
  }
}
