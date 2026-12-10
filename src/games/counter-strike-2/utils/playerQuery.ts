import { UserError } from '../../../lib/errors.js';

export type PlayerQuery = { kind: 'steam'; steamId64: string } | { kind: 'nickname'; nickname: string };

/**
 * Accepts a FACEIT nickname, a SteamID64 (17 digits starting with 7656) or a Steam profile
 * link of the form steamcommunity.com/profiles/<SteamID64>. Custom Steam URLs (/id/name)
 * would need the Steam API to resolve, so they are refused with a clear message.
 */
export function parsePlayerQuery(input: string): PlayerQuery {
  const v = input.trim();
  const profile = /steamcommunity\.com\/profiles\/(\d{17})/i.exec(v);
  if (profile) return { kind: 'steam', steamId64: profile[1]! };
  if (/steamcommunity\.com\/id\//i.test(v)) {
    throw new UserError('Les liens Steam personnalisés (`/id/…`) ne sont pas pris en charge. Utilise le pseudo FACEIT ou le SteamID64 (17 chiffres).');
  }
  if (/^7656\d{13}$/.test(v)) return { kind: 'steam', steamId64: v };
  if (!/^[\w.\-]{2,32}$/u.test(v)) throw new UserError('Pseudo FACEIT invalide.');
  return { kind: 'nickname', nickname: v };
}
