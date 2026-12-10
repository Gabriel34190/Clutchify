import { UserError } from './errors.js';

/** Returns the offset (ms) of `timeZone` relative to UTC at the given instant. */
export function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(dtf.formatToParts(instant).map((p) => [p.type, p.value]));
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

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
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
  const s = input.trim();
  if (/^\d{10}$/.test(s)) return new Date(Number(s) * 1000);
  const m =
    /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2})[:hH](\d{2})$/.exec(s) ??
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2})[:hH](\d{2})$/.exec(s);
  if (!m) {
    throw new UserError('Format de date invalide. Utilise `JJ/MM/AAAA HH:MM` (ex. `24/12/2026 20:30`).');
  }
  const iso = s.includes('-');
  const year = Number(iso ? m[1] : m[3]);
  const month = Number(m[2]);
  const day = Number(iso ? m[3] : m[1]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new UserError('Date invalide : vérifie le jour, le mois et l’heure.');
  }
  const naiveUtc = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(naiveUtc);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) {
    throw new UserError('Cette date n’existe pas dans le calendrier.');
  }
  // Two passes handle DST transitions correctly.
  let ts = naiveUtc - timeZoneOffsetMs(new Date(naiveUtc), timeZone);
  ts = naiveUtc - timeZoneOffsetMs(new Date(ts), timeZone);
  return new Date(ts);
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
