import { UserError } from './errors.js';

/** Returns the offset (ms) of `timeZone` relative to UTC at the given instant. */
export function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const dateTimeFormat = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(dateTimeFormat.formatToParts(instant).map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a wall-clock date typed by a user in the guild's timezone.
 * Accepted: `JJ/MM/AAAA HH:MM`, `AAAA-MM-JJ HH:MM` (also `HHhMM`), or a unix timestamp.
 */
export function parseUserDate(input: string, timeZone: string): Date {
  const text = input.trim();
  if (/^\d{10}$/.test(text)) return new Date(Number(text) * 1000);
  const match =
    /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2})[:hH](\d{2})$/.exec(text) ??
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2})[:hH](\d{2})$/.exec(text);
  if (!match) {
    throw new UserError('Format de date invalide. Utilise `JJ/MM/AAAA HH:MM` (ex. `24/12/2026 20:30`).');
  }
  const iso = text.includes('-');
  const year = Number(iso ? match[1] : match[3]);
  const month = Number(match[2]);
  const day = Number(iso ? match[3] : match[1]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new UserError('Date invalide : vérifie le jour, le mois et l’heure.');
  }
  const naiveUtc = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(naiveUtc);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) {
    throw new UserError('Cette date n’existe pas dans le calendrier.');
  }
  // Two passes handle DST transitions correctly.
  let timestamp = naiveUtc - timeZoneOffsetMs(new Date(naiveUtc), timeZone);
  timestamp = naiveUtc - timeZoneOffsetMs(new Date(timestamp), timeZone);
  return new Date(timestamp);
}

/** Discord dynamic timestamp markup (rendered in each viewer's own timezone). */
export function discordTime(date: Date, style: 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R' = 'f'): string {
  return `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
}

export type Period = 'all' | '7d' | '30d' | '90d' | '365d';

export function periodStart(period: Period, now = new Date()): Date | undefined {
  const days = { all: 0, '7d': 7, '30d': 30, '90d': 90, '365d': 365 }[period];
  return days ? new Date(now.getTime() - days * 86_400_000) : undefined;
}
