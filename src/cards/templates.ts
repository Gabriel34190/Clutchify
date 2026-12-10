/**
 * Card templates. A template is pure data (palette + decorative pattern + labels) consumed
 * by the shared layout renderer. Adding a template = adding one entry here.
 */
export type Pattern = 'grid' | 'lines' | 'hex' | 'rays' | 'holo';

export interface CardTemplate {
  id: string;
  label: string;
  /** Background gradient (top → bottom). */
  background: string[];
  /** Metallic frame gradient. */
  frame: string[];
  frameWidth: number;
  accent: string;
  glow: string;
  text: string;
  textMuted: string;
  statPanel: string;
  pattern: Pattern;
  patternColor: string;
  ribbon?: string;
  particles?: boolean;
}

export const CARD_TEMPLATES = {
  classic: {
    id: 'classic',
    label: 'Classic',
    background: ['#16131f', '#0b0a10', '#07060b'],
    frame: ['#e5e7eb', '#9ca3af', '#4b5563', '#d1d5db'],
    frameWidth: 10,
    accent: '#a855f7',
    glow: 'rgba(168,85,247,0.45)',
    text: '#f8f7fc',
    textMuted: '#a1a1b5',
    statPanel: 'rgba(255,255,255,0.05)',
    pattern: 'grid',
    patternColor: 'rgba(255,255,255,0.035)',
  },
  pro: {
    id: 'pro',
    label: 'Pro',
    background: ['#1b0f33', '#0d0718', '#07060b'],
    frame: ['#c084fc', '#7c3aed', '#3b0764', '#a855f7'],
    frameWidth: 12,
    accent: '#b84dff',
    glow: 'rgba(184,77,255,0.65)',
    text: '#ffffff',
    textMuted: '#c4b5fd',
    statPanel: 'rgba(168,85,247,0.10)',
    pattern: 'lines',
    patternColor: 'rgba(184,77,255,0.08)',
  },
  elite: {
    id: 'elite',
    label: 'Elite',
    background: ['#0f1020', '#120a24', '#050409'],
    frame: ['#f8fafc', '#94a3b8', '#a855f7', '#e2e8f0', '#64748b'],
    frameWidth: 14,
    accent: '#e2e8f0',
    glow: 'rgba(226,232,240,0.45)',
    text: '#ffffff',
    textMuted: '#cbd5e1',
    statPanel: 'rgba(226,232,240,0.07)',
    pattern: 'hex',
    patternColor: 'rgba(226,232,240,0.06)',
    ribbon: 'ELITE',
  },
  legendary: {
    id: 'legendary',
    label: 'Legendary',
    background: ['#26103f', '#120820', '#060409'],
    frame: ['#fde68a', '#f59e0b', '#92400e', '#fcd34d', '#b45309'],
    frameWidth: 16,
    accent: '#fbbf24',
    glow: 'rgba(251,191,36,0.6)',
    text: '#fffbeb',
    textMuted: '#fcd34d',
    statPanel: 'rgba(251,191,36,0.09)',
    pattern: 'rays',
    patternColor: 'rgba(251,191,36,0.07)',
    ribbon: 'LEGENDARY',
    particles: true,
  },
  special: {
    id: 'special',
    label: 'Special Edition',
    background: ['#0b1026', '#1a0b2e', '#07060b'],
    frame: ['#22d3ee', '#a855f7', '#ec4899', '#facc15', '#22d3ee'],
    frameWidth: 14,
    accent: '#22d3ee',
    glow: 'rgba(236,72,153,0.55)',
    text: '#ffffff',
    textMuted: '#a5f3fc',
    statPanel: 'rgba(34,211,238,0.08)',
    pattern: 'holo',
    patternColor: 'rgba(255,255,255,0.06)',
    ribbon: 'SPECIAL EDITION',
    particles: true,
  },
} as const satisfies Record<string, CardTemplate>;

export type CardTemplateId = keyof typeof CARD_TEMPLATES;
export const CARD_TEMPLATE_IDS = Object.keys(CARD_TEMPLATES) as CardTemplateId[];

export function getTemplate(id: string | null | undefined): CardTemplate {
  return (CARD_TEMPLATES as Record<string, CardTemplate>)[id ?? ''] ?? CARD_TEMPLATES.classic;
}
