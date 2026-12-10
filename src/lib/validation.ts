import { UserError } from './errors.js';

/** Trims, collapses whitespace, strips control chars and Discord mass mentions. */
export function cleanText(input: string): string {
  return input
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/@(everyone|here)/gi, '@​$1')
    .trim();
}

export function requireText(input: string | null | undefined, field: string, opts: { min?: number; max: number }): string {
  const v = cleanText(input ?? '').replace(/[ \t]+/g, ' ');
  const min = opts.min ?? 1;
  if (v.length < min) throw new UserError(`${field} : ${min} caractère(s) minimum.`);
  if (v.length > opts.max) throw new UserError(`${field} : ${opts.max} caractères maximum.`);
  return v;
}

export function optionalText(input: string | null | undefined, field: string, max: number): string | null {
  if (input === null || input === undefined) return null;
  const v = cleanText(input);
  if (v === '') return null;
  if (v.length > max) throw new UserError(`${field} : ${max} caractères maximum.`);
  return v;
}

/** Accepts `#a855f7`, `a855f7`, `#fff`. Returns an integer RGB. */
export function parseColor(input: string, field = 'Couleur'): number {
  let hex = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = hex.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(hex)) throw new UserError(`${field} invalide : utilise un code hexadécimal comme \`#A855F7\`.`);
  return parseInt(hex, 16);
}

export function colorToHex(color: number | null | undefined, fallback = '#a855f7'): string {
  if (color === null || color === undefined) return fallback;
  return `#${color.toString(16).padStart(6, '0')}`;
}

const regionNames = new Intl.DisplayNames(['fr'], { type: 'region' });
/** Label ICU returns for unknown regions (ZZ is the 'unknown region' code). */
const UNKNOWN_REGION = regionNames.of('ZZ');

/** Validates an ISO 3166-1 alpha-2 code. */
export function parseCountry(input: string): string {
  const code = input.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new UserError('Nationalité : utilise un code pays à 2 lettres (ex. `FR`, `BE`, `CA`).');
  let name: string | undefined;
  try {
    name = regionNames.of(code);
  } catch {
    name = undefined;
  }
  if (!name || name === code || name === UNKNOWN_REGION) throw new UserError(`Code pays inconnu : ${code}.`);
  return code;
}

export function countryName(code: string): string {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

export function countryFlag(code: string): string {
  return [...code.toUpperCase()].map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65)).join('');
}

export function intInRange(v: number, field: string, min: number, max: number): number {
  if (!Number.isInteger(v) || v < min || v > max) throw new UserError(`${field} : entre ${min} et ${max}.`);
  return v;
}

/** Case-insensitive match of a game against the guild's configured list. */
export function resolveGame(input: string, allowed: readonly string[]): string {
  const g = requireText(input, 'Jeu', { max: 40 });
  if (allowed.length === 0) return g;
  const found = allowed.find((a) => a.toLowerCase() === g.toLowerCase());
  if (!found) throw new UserError(`Jeu non configuré sur ce serveur. Jeux disponibles : ${allowed.join(', ')}.`);
  return found;
}
