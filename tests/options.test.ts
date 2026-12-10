import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static guard: every option read in a command file (`options.getString('x')`…) must be
 * declared in that file (`.setName('x')`). Catches typos that would only fail in production.
 */
const DIR = path.resolve('src/bot/commands');

describe('command options', () => {
  for (const file of readdirSync(DIR).filter((f) => f.endsWith('.ts'))) {
    it(`${file}: every read option is declared`, () => {
      const src = readFileSync(path.join(DIR, file), 'utf8');
      const declared = new Set([...src.matchAll(/\.setName\('([a-z0-9_-]+)'\)/g)].map((m) => m[1]));
      const used = [...src.matchAll(/options\.get(?:String|Integer|Boolean|User|Role|Channel|Attachment|Number|Member)\('([a-z0-9_-]+)'/g)].map((m) => m[1]);
      const missing = used.filter((u) => !declared.has(u));
      expect(missing, `undeclared options in ${file}`).toEqual([]);
    });
  }
});
