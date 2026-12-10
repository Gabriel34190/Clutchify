/** Bracket colour presets. `accent` drives boxes, connectors and glow; `bg` is the backdrop gradient. */
export interface BracketTheme {
  id: string;
  label: string;
  accent: string;
  bg: [string, string];
}

export const BRACKET_THEMES: readonly BracketTheme[] = [
  { id: 'violet', label: 'Violet néon (Clutchify)', accent: '#b84dff', bg: ['#140e22', '#07060b'] },
  { id: 'cyan', label: 'Cyber cyan', accent: '#22d3ee', bg: ['#071a22', '#05080b'] },
  { id: 'gold', label: 'Or royal', accent: '#facc15', bg: ['#1c1607', '#0b0905'] },
  { id: 'red', label: 'Rouge sang', accent: '#ef4444', bg: ['#220a0c', '#0b0606'] },
  { id: 'green', label: 'Vert toxique', accent: '#4ade80', bg: ['#08200f', '#050b07'] },
  { id: 'pink', label: 'Rose néon', accent: '#f472b6', bg: ['#220a19', '#0b060a'] },
  { id: 'blue', label: 'Bleu électrique', accent: '#3b82f6', bg: ['#0a1430', '#05070d'] },
  { id: 'white', label: 'Blanc minimal', accent: '#e5e7eb', bg: ['#16161a', '#09090b'] },
];

export const DEFAULT_BRACKET_THEME = BRACKET_THEMES[0]!;

export function bracketTheme(id: string | null | undefined): BracketTheme {
  return BRACKET_THEMES.find((t) => t.id === id) ?? DEFAULT_BRACKET_THEME;
}
