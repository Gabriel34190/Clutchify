/**
 * File: riotId.ts
 * Description: Parser for Riot IDs ("Name#TAG") typed in VALORANT commands.
 * Responsibilities:
 * - Validate and split user input into name and tag.
 * Intentionally a copy of the LoL module's parser: game modules never import each other,
 * so each one can change or be removed on its own.
 */
import { UserError } from '../../../lib/errors.js';

export interface RiotId {
  name: string;
  tag: string;
}

export function parseRiotId(input: string): RiotId {
  const match = /^\s*([^#]{1,32}?)\s*#\s*([^#\s]{2,10})\s*$/u.exec(input);
  if (!match) throw new UserError('Riot ID invalide. Format attendu : `Pseudo#TAG` (par exemple `TenZ#0505`).');
  return { name: match[1]!, tag: match[2]! };
}
