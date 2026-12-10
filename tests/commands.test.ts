import { describe, expect, it } from 'vitest';
import { COMMANDS, COMPONENTS } from '../src/bot/registry.js';

/** Validates every command definition against Discord's limits (the builders throw on invalid data). */
describe('slash command definitions', () => {
  const json = COMMANDS.map((command) => command.data.toJSON());

  it('serialise without errors and have unique names', () => {
    expect(new Set(json.map((command) => command.name)).size).toBe(json.length);
  });

  it('respect Discord limits', () => {
    for (const command of json) {
      expect(command.name).toMatch(/^[a-z0-9_-]{1,32}$/);
      expect(command.description.length).toBeLessThanOrEqual(100);
      type OptionJson = { name: string; description: string; type: number; required?: boolean; choices?: unknown[]; options?: OptionJson[] };
      const subcommands = (command.options ?? []) as OptionJson[];
      expect(subcommands.length).toBeLessThanOrEqual(25);
      for (const subcommand of subcommands) {
        expect(subcommand.description.length, `${command.name} ${subcommand.name}`).toBeLessThanOrEqual(100);
        const options = subcommand.type === 1 ? (subcommand.options ?? []) : [subcommand];
        expect(options.length).toBeLessThanOrEqual(25);
        let seenOptional = false;
        for (const option of options) {
          expect(option.name, `${command.name}/${subcommand.name}`).toMatch(/^[a-z0-9_-]{1,32}$/);
          expect(option.description.length, `${command.name}/${subcommand.name}/${option.name}`).toBeLessThanOrEqual(100);
          expect((option.choices ?? []).length).toBeLessThanOrEqual(25);
          // Required options must come before optional ones.
          if (!option.required) seenOptional = true;
          else expect(seenOptional, `${command.name}/${subcommand.name}/${option.name} required after optional`).toBe(false);
        }
      }
      // Discord counts the characters of every name, description and choice (name + value): 8000 max.
      type Node = { name?: string; description?: string; options?: Node[]; choices?: { name: string; value: unknown }[] };
      const chars = (node: Node): number =>
        (node.name?.length ?? 0) + (node.description?.length ?? 0) + (node.choices ?? []).reduce((total, choice) => total + choice.name.length + String(choice.value).length, 0) + (node.options ?? []).reduce((total, child) => total + chars(child), 0);
      expect(chars(command as Node), command.name).toBeLessThanOrEqual(8000);
    }
  });

  it('component prefixes are unique', () => {
    expect(new Set(COMPONENTS.map((component) => component.prefix)).size).toBe(COMPONENTS.length);
  });
});
