import { describe, expect, it } from 'vitest';
import { COMMANDS, COMPONENTS } from '../src/bot/registry.js';

/** Validates every command definition against Discord's limits (the builders throw on invalid data). */
describe('slash command definitions', () => {
  const json = COMMANDS.map((c) => c.data.toJSON());

  it('serialise without errors and have unique names', () => {
    expect(new Set(json.map((c) => c.name)).size).toBe(json.length);
  });

  it('respect Discord limits', () => {
    for (const cmd of json) {
      expect(cmd.name).toMatch(/^[a-z0-9_-]{1,32}$/);
      expect(cmd.description.length).toBeLessThanOrEqual(100);
      type Opt = { name: string; description: string; type: number; required?: boolean; choices?: unknown[]; options?: Opt[] };
      const subs = (cmd.options ?? []) as Opt[];
      expect(subs.length).toBeLessThanOrEqual(25);
      for (const s of subs) {
        expect(s.description.length, `${cmd.name} ${s.name}`).toBeLessThanOrEqual(100);
        const opts = s.type === 1 ? (s.options ?? []) : [s];
        expect(opts.length).toBeLessThanOrEqual(25);
        let seenOptional = false;
        for (const o of opts) {
          expect(o.name, `${cmd.name}/${s.name}`).toMatch(/^[a-z0-9_-]{1,32}$/);
          expect(o.description.length, `${cmd.name}/${s.name}/${o.name}`).toBeLessThanOrEqual(100);
          expect((o.choices ?? []).length).toBeLessThanOrEqual(25);
          // Required options must come before optional ones.
          if (!o.required) seenOptional = true;
          else expect(seenOptional, `${cmd.name}/${s.name}/${o.name} required after optional`).toBe(false);
        }
      }
      // Discord counts the characters of every name, description and choice (name + value): 8000 max.
      type Node = { name?: string; description?: string; options?: Node[]; choices?: { name: string; value: unknown }[] };
      const chars = (n: Node): number =>
        (n.name?.length ?? 0) + (n.description?.length ?? 0) + (n.choices ?? []).reduce((t, c) => t + c.name.length + String(c.value).length, 0) + (n.options ?? []).reduce((t, o) => t + chars(o), 0);
      expect(chars(cmd as Node), cmd.name).toBeLessThanOrEqual(8000);
    }
  });

  it('component prefixes are unique', () => {
    expect(new Set(COMPONENTS.map((c) => c.prefix)).size).toBe(COMPONENTS.length);
  });
});
