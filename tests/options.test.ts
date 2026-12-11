import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static guard: every option read in a command file (`options.getString('x')`…) must be
 * declared in that file (`.setName('x')`). Catches typos that would only fail in production.
 */
const DIR = path.resolve('src/bot/commands');

describe('command options', () => {
  for (const file of readdirSync(DIR).filter((fileName) => fileName.endsWith('.ts'))) {
    it(`${file}: every read option is declared`, () => {
      const source = readFileSync(path.join(DIR, file), 'utf8');
      const declared = new Set([...source.matchAll(/\.setName\('([a-z0-9_-]+)'\)/g)].map((found) => found[1]));
      const used = [...source.matchAll(/options\.get(?:String|Integer|Boolean|User|Role|Channel|Attachment|Number|Member)\('([a-z0-9_-]+)'/g)].map((found) => found[1]);
      const missing = used.filter((optionName) => !declared.has(optionName));
      expect(missing, `undeclared options in ${file}`).toEqual([]);
    });
  }
});
