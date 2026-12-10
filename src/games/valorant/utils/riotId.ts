import { UserError } from '../../../lib/errors.js';

/**
 * "Name#TAG" parser. A copy of the LoL module's on purpose: game modules never import each
 * other, so each can change or be removed on its own.
 */
export interface RiotId {
  name: string;
  tag: string;
}

export function parseRiotId(input: string): RiotId {
  const m = /^\s*([^#]{1,32}?)\s*#\s*([^#\s]{2,10})\s*$/u.exec(input);
  if (!m) throw new UserError('Riot ID invalide. Format attendu : `Pseudo#TAG` (par exemple `TenZ#0505`).');
  return { name: m[1]!, tag: m[2]! };
}
