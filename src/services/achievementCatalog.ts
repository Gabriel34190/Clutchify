/**
 * Achievement catalog. Automatic achievements are granted from recorded results only;
 * manual ones are granted by organizers (with an optional note).
 */
export type BadgeIcon = 'trophy' | 'medal' | 'star' | 'crown' | 'flame' | 'bolt' | 'shield' | 'ticket' | 'target' | 'gem';

export interface AchievementDefinition {
  code: string;
  name: string;
  description: string;
  emoji: string;
  color: string;
  icon: BadgeIcon;
  target: 'player' | 'team' | 'both';
  manual: boolean;
}

export const ACHIEVEMENTS: readonly AchievementDefinition[] = [
  { code: 'CHAMPION', name: 'Champion', description: 'A remporté un tournoi.', emoji: '🏆', color: '#facc15', icon: 'trophy', target: 'both', manual: false },
  { code: 'FINALIST', name: 'Finaliste', description: 'A terminé deuxième d’un tournoi.', emoji: '🥈', color: '#cbd5e1', icon: 'medal', target: 'both', manual: false },
  { code: 'UNDEFEATED', name: 'Invaincu', description: 'A remporté un tournoi sans perdre un seul match.', emoji: '🛡️', color: '#22d3ee', icon: 'shield', target: 'both', manual: false },
  { code: 'MVP', name: 'MVP du match', description: 'Désigné meilleur joueur d’un match.', emoji: '⭐', color: '#a855f7', icon: 'star', target: 'player', manual: false },
  { code: 'TOURNAMENT_MVP', name: 'MVP du tournoi', description: 'Désigné meilleur joueur d’un tournoi.', emoji: '🌟', color: '#c084fc', icon: 'gem', target: 'player', manual: false },
  { code: 'FIRST_WIN', name: 'Première victoire', description: 'Première victoire enregistrée.', emoji: '🎯', color: '#4ade80', icon: 'target', target: 'player', manual: false },
  { code: 'WIN_STREAK_3', name: 'Série de 3', description: '3 victoires consécutives.', emoji: '🔥', color: '#fb923c', icon: 'flame', target: 'player', manual: false },
  { code: 'WIN_STREAK_5', name: 'Série de 5', description: '5 victoires consécutives.', emoji: '🔥', color: '#f97316', icon: 'flame', target: 'player', manual: false },
  { code: 'WIN_STREAK_10', name: 'Inarrêtable', description: '10 victoires consécutives.', emoji: '⚡', color: '#ef4444', icon: 'bolt', target: 'player', manual: false },
  { code: 'EVENT_PARTICIPANT', name: 'Présent !', description: 'A participé à un événement communautaire.', emoji: '🎟️', color: '#60a5fa', icon: 'ticket', target: 'player', manual: false },
  { code: 'BEST_PLAYER', name: 'Meilleur joueur', description: 'Distinction décernée par les organisateurs.', emoji: '👑', color: '#eab308', icon: 'crown', target: 'player', manual: true },
  { code: 'BEST_CAPTAIN', name: 'Meilleur capitaine', description: 'Distinction décernée par les organisateurs.', emoji: '🎖️', color: '#d946ef', icon: 'crown', target: 'player', manual: true },
  { code: 'FEAT', name: 'Exploit', description: 'Exploit particulier salué par les organisateurs.', emoji: '💎', color: '#2dd4bf', icon: 'gem', target: 'both', manual: true },
];

const BY_CODE = new Map(ACHIEVEMENTS.map((definition) => [definition.code, definition]));

export function achievement(code: string): AchievementDefinition {
  return BY_CODE.get(code) ?? { code, name: code, description: '', emoji: '🏅', color: '#a855f7', icon: 'medal', target: 'both', manual: true };
}

export const MANUAL_ACHIEVEMENTS = ACHIEVEMENTS.filter((definition) => definition.manual);
export const STREAK_THRESHOLDS: readonly [number, string][] = [
  [3, 'WIN_STREAK_3'],
  [5, 'WIN_STREAK_5'],
  [10, 'WIN_STREAK_10'],
];
