import { UserError } from '../../../lib/errors.js';

export interface RiotId {
  gameName: string;
  tagLine: string;
}

/**
 * Parses "Name#TAG". Riot allows 3–16 characters for the name and 3–5 for the tag; we stay
 * a bit lenient (older accounts) and let Riot answer "not found" for anything else.
 */
export function parseRiotId(input: string): RiotId {
  const match = /^\s*([^#]{1,32}?)\s*#\s*([^#\s]{2,10})\s*$/u.exec(input);
  if (!match) throw new UserError('Riot ID invalide. Format attendu : `Pseudo#TAG` (par exemple `Faker#KR1`).');
  return { gameName: match[1]!, tagLine: match[2]! };
}

export const formatRiotId = (id: RiotId) => `${id.gameName}#${id.tagLine}`;
