import { describe, expect, it } from 'vitest';
import { UserError } from '../src/lib/errors.js';
import { parseUserDate } from '../src/lib/time.js';
import { cleanText, parseColor, parseCountry, resolveGame } from '../src/lib/validation.js';
import { Level, resolveLevel, canManageTeam, assertCanEditPlayer } from '../src/services/permissions.js';

describe('dates', () => {
  it('parses wall-clock time in the guild timezone, across DST', () => {
    expect(parseUserDate('24/12/2026 20:30', 'Europe/Paris').toISOString()).toBe('2026-12-24T19:30:00.000Z');
    expect(parseUserDate('2026-07-14 21:00', 'Europe/Paris').toISOString()).toBe('2026-07-14T19:00:00.000Z');
    expect(parseUserDate('01/03/2026 09h15', 'America/New_York').toISOString()).toBe('2026-03-01T14:15:00.000Z');
  });
  it('rejects invalid dates', () => {
    expect(() => parseUserDate('31/02/2026 10:00', 'UTC')).toThrow(UserError);
    expect(() => parseUserDate('demain', 'UTC')).toThrow(UserError);
  });
});

describe('validation', () => {
  it('neutralises mass mentions and control characters', () => {
    expect(cleanText(' hi @everyone\u0007 ')).toBe('hi @​everyone');
  });
  it('parses colors and countries', () => {
    expect(parseColor('#fff')).toBe(0xffffff);
    expect(parseColor('A855F7')).toBe(0xa855f7);
    expect(() => parseColor('purple')).toThrow(UserError);
    expect(parseCountry('be')).toBe('BE');
    expect(() => parseCountry('ZZ')).toThrow(UserError);
  });
  it('matches games case-insensitively', () => {
    expect(resolveGame('valorant', ['Valorant'])).toBe('Valorant');
    expect(resolveGame('Anything', [])).toBe('Anything');
    expect(() => resolveGame('Chess', ['Valorant'])).toThrow(UserError);
  });
});

describe('permissions', () => {
  const permissionConfig = { botOwnerIds: ['1'], organizerRoleId: 'org' };
  it('resolves levels', () => {
    expect(resolveLevel({ userId: '1', guildId: 'g', hasAdminPermission: false, roleIds: [] }, permissionConfig)).toBe(Level.BOT_ADMIN);
    expect(resolveLevel({ userId: '2', guildId: 'g', hasAdminPermission: true, roleIds: [] }, permissionConfig)).toBe(Level.GUILD_ADMIN);
    expect(resolveLevel({ userId: '3', guildId: 'g', hasAdminPermission: false, roleIds: ['org'] }, permissionConfig)).toBe(Level.ORGANIZER);
    expect(resolveLevel({ userId: '4', guildId: 'g', hasAdminPermission: false, roleIds: ['x'] }, permissionConfig)).toBe(Level.MEMBER);
  });
  it('team-scoped rights', () => {
    const member = { userId: '4', guildId: 'g', level: Level.MEMBER };
    expect(canManageTeam(member, ['captain'])).toBe(true);
    expect(canManageTeam(member, ['manager'])).toBe(true);
    expect(canManageTeam(member, ['player'])).toBe(false);
    expect(canManageTeam({ ...member, level: Level.ORGANIZER }, [])).toBe(true);
    expect(() => assertCanEditPlayer(member, '5')).toThrow();
    expect(() => assertCanEditPlayer(member, '4')).not.toThrow();
  });
});
