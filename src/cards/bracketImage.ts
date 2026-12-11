import { createCanvas, type Image } from '@napi-rs/canvas';
import type { Match, MatchStage } from '../db/schema.js';
import { DEFAULT_BRACKET_THEME } from './bracketThemes.js';
import { body, chamferRect, display, drawContain, drawCover, fitText, glow, hexToRgba, linearGradient, noGlow, roundRect, type CanvasContext } from './draw.js';
import { ensureFonts } from './fonts.js';
import { drawLogoFull } from './logo.js';
import { BRAND } from './theme.js';

const BOX_WIDTH = 300;
const BOX_HEIGHT = 80;
const COLUMN_GAP = 70;
const ROW_GAP = 36;
const PADDING = 40;
const HEADER_HEIGHT = 130;
const LOGO_SIZE = 30;
const CHAMPION_WIDTH = 300;
const CHAMPION_HEIGHT = 120;
const GOLD_GRADIENT = ['#fef3c7', '#facc15', '#d97706'];

/** Visual options of a bracket image. Everything is optional: defaults give the Clutchify look. */
export interface BracketStyle {
  /** Main colour (boxes, connectors, glow), `#rrggbb`. */
  accent: string;
  /** Backdrop gradient (top, bottom). */
  backdropGradient: [string, string];
  /** Neon glow on connectors and boxes. */
  neon: boolean;
  /** Picture drawn behind the bracket (darkened for readability). */
  background: Image | null;
  /** Team logos by team id. */
  logos: Map<string, Image>;
  /** Tournament winner: crowned at the end of the bracket. */
  championId: string | null;
  /** Tournament logo shown in the header. */
  tournamentLogo: Image | null;
}

export const DEFAULT_BRACKET_STYLE: BracketStyle = {
  accent: DEFAULT_BRACKET_THEME.accent,
  backdropGradient: DEFAULT_BRACKET_THEME.backdropGradient,
  neon: true,
  background: null,
  logos: new Map(),
  championId: null,
  tournamentLogo: null,
};

interface Section {
  title: string | null;
  stages: MatchStage[];
  size: number;
  countFor: (round: number) => number;
  matches: Match[];
}

function loserBracketCount(size: number, round: number): number {
  return Math.max(1, size / 2 ** (Math.floor((round + 1) / 2) + 1));
}

/**
 * Renders elimination brackets (single, double, playoffs) as an image, ending with the
 * champion's crown. Positions come from each match's slot in the full bracket, so byes
 * leave clean gaps.
 */
export function renderBracketImage(title: string, matches: Match[], names: Map<string, string>, styleOverrides: Partial<BracketStyle> = {}): Buffer {
  ensureFonts();
  const style: BracketStyle = { ...DEFAULT_BRACKET_STYLE, ...styleOverrides };
  const eliminationMatches = matches.filter((match) => ['main', 'playoff', 'upper', 'lower', 'grand_final', 'grand_final_reset'].includes(match.stage));
  const upper = eliminationMatches.filter((match) => match.stage === 'main' || match.stage === 'playoff' || match.stage === 'upper');
  const lower = eliminationMatches.filter((match) => match.stage === 'lower');
  const finals = eliminationMatches.filter((match) => (match.stage === 'grand_final' || match.stage === 'grand_final_reset') && match.status !== 'cancelled');
  const upperRounds = Math.max(1, ...upper.map((match) => match.round));
  const size = 2 ** upperRounds;
  const sections: Section[] = [
    { title: lower.length ? 'WINNER BRACKET' : null, stages: ['main', 'playoff', 'upper'], size, countFor: (round) => size / 2 ** round, matches: upper },
  ];
  if (lower.length) sections.push({ title: 'LOSER BRACKET', stages: ['lower'], size, countFor: (round) => loserBracketCount(size, round), matches: lower });

  const sectionHeights = sections.map((section) => {
    const maxCount = Math.max(1, ...[...new Set(section.matches.map((match) => match.round))].map((round) => section.countFor(round)));
    return Math.max(maxCount * (BOX_HEIGHT + ROW_GAP), CHAMPION_HEIGHT + 140) + (section.title ? 50 : 0);
  });
  const lowerRounds = Math.max(0, ...lower.map((match) => match.round));
  const columnCount = Math.max(upperRounds + finals.length, lowerRounds);
  const bodyHeight = sectionHeights.reduce((sum, height) => sum + height, 0);
  const imageWidth = PADDING * 2 + columnCount * (BOX_WIDTH + COLUMN_GAP) + CHAMPION_WIDTH;
  const imageHeight = HEADER_HEIGHT + bodyHeight + PADDING + 40;
  const canvas = createCanvas(Math.max(imageWidth, 900), Math.min(imageHeight, 8000));
  const context = canvas.getContext('2d');
  drawBackdrop(context, canvas.width, canvas.height, style);

  // Header.
  drawLogoFull(context, PADDING, 46, 40);
  context.fillStyle = BRAND.white;
  if (style.neon) glow(context, hexToRgba(style.accent, 0.8), 18);
  fitText(context, title.toUpperCase(), PADDING, 104, canvas.width - 2 * PADDING - (style.tournamentLogo ? 110 : 0), 32, (fontSize) => display(fontSize, 800));
  noGlow(context);
  if (style.tournamentLogo) drawContain(context, style.tournamentLogo, canvas.width - PADDING - 90, 20, 90, 90);
  context.fillStyle = linearGradient(context, PADDING, 0, canvas.width - PADDING, 0, [hexToRgba(style.accent, 0.9), hexToRgba(style.accent, 0)]);
  context.fillRect(PADDING, 118, canvas.width - 2 * PADDING, 2);

  // Layout.
  const positions = new Map<string, { x: number; y: number }>();
  let top = HEADER_HEIGHT;
  sections.forEach((section, sectionIndex) => {
    if (section.title) {
      context.fillStyle = style.accent;
      context.font = display(20, 800);
      context.fillText(section.title, PADDING, top + 30);
      top += 50;
    }
    const sectionHeight = sectionHeights[sectionIndex]! - (section.title ? 50 : 0);
    for (const match of section.matches) {
      const count = section.countFor(match.round);
      const x = PADDING + (match.round - 1) * (BOX_WIDTH + COLUMN_GAP);
      const y = top + ((match.position + 0.5) * sectionHeight) / count - BOX_HEIGHT / 2;
      positions.set(match.id, { x, y });
    }
    top += sectionHeight;
  });
  // Grand finals to the right of the upper bracket, vertically centred.
  finals.sort((first, second) => first.round - second.round);
  finals.forEach((match, index) => {
    positions.set(match.id, { x: PADDING + (upperRounds + index) * (BOX_WIDTH + COLUMN_GAP), y: HEADER_HEIGHT + (bodyHeight - BOX_HEIGHT) / 2 });
  });

  // Connectors.
  const links: [number, number, number, number][] = [];
  for (const match of eliminationMatches) {
    const from = positions.get(match.id);
    const to = match.nextMatchId ? positions.get(match.nextMatchId) : undefined;
    if (!from || !to) continue;
    links.push([from.x + BOX_WIDTH, from.y + BOX_HEIGHT / 2, to.x, to.y + (match.nextSlot === 1 ? BOX_HEIGHT * 0.28 : BOX_HEIGHT * 0.72)]);
  }
  // The deciding match leads to the champion's crown.
  const decider = finals.length ? finals[finals.length - 1]! : upper.filter((match) => match.round === upperRounds && !match.nextMatchId).sort((first, second) => first.position - second.position)[0];
  const anchor = decider ? positions.get(decider.id) : undefined;
  const champion = anchor ? { x: anchor.x + BOX_WIDTH + COLUMN_GAP, centerY: anchor.y + BOX_HEIGHT / 2 } : null;
  if (anchor && champion) links.push([anchor.x + BOX_WIDTH, anchor.y + BOX_HEIGHT / 2, champion.x, champion.centerY + 30]);
  drawLinks(context, links, style);

  for (const match of eliminationMatches) {
    const position = positions.get(match.id);
    if (position) drawMatchBox(context, match, position.x, position.y, names, style);
  }
  if (champion) drawChampion(context, champion.x, champion.centerY, style.championId, names, style);
  return canvas.toBuffer('image/png');
}

function drawBackdrop(context: CanvasContext, width: number, height: number, style: BracketStyle): void {
  context.fillStyle = linearGradient(context, 0, 0, 0, height, style.backdropGradient);
  context.fillRect(0, 0, width, height);
  if (style.background) {
    drawCover(context, style.background, 0, 0, width, height);
    // Darken the picture so names stay readable, keeping a hint of the theme colour.
    context.fillStyle = linearGradient(context, 0, 0, 0, height, [hexToRgba(style.backdropGradient[0], 0.72), hexToRgba(style.backdropGradient[1], 0.86)]);
    context.fillRect(0, 0, width, height);
  }
  if (style.neon) {
    const halo = context.createRadialGradient(width * 0.75, height * 0.5, 20, width * 0.75, height * 0.5, Math.max(width, height) * 0.6);
    halo.addColorStop(0, hexToRgba(style.accent, 0.14));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    context.fillStyle = halo;
    context.fillRect(0, 0, width, height);
  }
}

function drawLinks(context: CanvasContext, links: [number, number, number, number][], style: BracketStyle): void {
  const path = ([fromX, fromY, toX, toY]: [number, number, number, number]) => {
    const middleX = fromX + COLUMN_GAP / 2;
    context.beginPath();
    context.moveTo(fromX, fromY);
    context.lineTo(middleX, fromY);
    context.lineTo(middleX, toY);
    context.lineTo(toX, toY);
    context.stroke();
  };
  context.save();
  context.lineJoin = 'round';
  if (style.neon) {
    // Glow pass, then a bright core: the classic neon tube.
    glow(context, style.accent, 16);
    context.strokeStyle = hexToRgba(style.accent, 0.85);
    context.lineWidth = 4;
    links.forEach(path);
    noGlow(context);
    context.strokeStyle = 'rgba(255,255,255,0.75)';
    context.lineWidth = 1.2;
    links.forEach(path);
  } else {
    context.strokeStyle = hexToRgba(style.accent, 0.55);
    context.lineWidth = 2.5;
    links.forEach(path);
  }
  context.restore();
}

function drawTeamLogo(context: CanvasContext, logo: Image | undefined, name: string | null, x: number, y: number, style: BracketStyle): void {
  context.save();
  roundRect(context, x, y, LOGO_SIZE, LOGO_SIZE, 7);
  context.fillStyle = hexToRgba(style.accent, logo ? 0.08 : 0.22);
  context.fill();
  if (logo) {
    context.clip();
    drawContain(context, logo, x + 1, y + 1, LOGO_SIZE - 2, LOGO_SIZE - 2);
  } else if (name) {
    context.fillStyle = BRAND.white;
    context.textAlign = 'center';
    context.font = display(13, 900);
    context.fillText((name.trim()[0] ?? '?').toUpperCase(), x + LOGO_SIZE / 2, y + LOGO_SIZE / 2 + 5);
  }
  context.restore();
}

function drawMatchBox(context: CanvasContext, match: Match, x: number, y: number, names: Map<string, string>, style: BracketStyle): void {
  const live = match.status === 'ready' || match.status === 'reported';
  context.save();
  if (style.neon) glow(context, hexToRgba(style.accent, live ? 0.9 : 0.45), live ? 24 : 10);
  else if (live) glow(context, hexToRgba(style.accent, 0.5), 12);
  chamferRect(context, x, y, BOX_WIDTH, BOX_HEIGHT, 10);
  context.fillStyle = 'rgba(16,13,28,0.94)';
  context.fill();
  noGlow(context);
  context.strokeStyle = live || style.neon ? style.accent : 'rgba(255,255,255,0.14)';
  context.lineWidth = live ? 2.5 : style.neon ? 1.6 : 1.5;
  context.stroke();
  const label = match.stage === 'grand_final' ? 'GRANDE FINALE' : match.stage === 'grand_final_reset' ? 'REVANCHE' : `#${match.number}`;
  context.fillStyle = live ? style.accent : BRAND.steel;
  context.font = body(15, 700);
  context.fillText(live ? `${label} · EN JEU` : label, x + 6, y - 6);
  const row = (teamId: string | null, score: number | null, slotIndex: number) => {
    const rowY = y + slotIndex * (BOX_HEIGHT / 2);
    const won = match.status === 'completed' && match.winnerId && teamId === match.winnerId;
    const lost = match.status === 'completed' && match.winnerId && teamId && teamId !== match.winnerId;
    if (won) {
      context.fillStyle = linearGradient(context, x, 0, x + BOX_WIDTH, 0, [hexToRgba(style.accent, 0.38), hexToRgba(style.accent, 0.06)]);
      context.fillRect(x + 2, rowY + 2, BOX_WIDTH - 4, BOX_HEIGHT / 2 - 4);
    }
    const name = teamId ? (names.get(teamId) ?? '?') : null;
    if (teamId) {
      context.save();
      if (lost) context.globalAlpha = 0.45;
      drawTeamLogo(context, style.logos.get(teamId), name, x + 8, rowY + (BOX_HEIGHT / 2 - LOGO_SIZE) / 2, style);
      context.restore();
    }
    context.fillStyle = teamId ? (lost ? '#6b6680' : BRAND.white) : '#4b4660';
    fitText(context, name ?? 'À déterminer', x + (teamId ? 8 + LOGO_SIZE + 10 : 12), rowY + BOX_HEIGHT / 4 + 8, BOX_WIDTH - LOGO_SIZE - 90, 22, (fontSize) => body(fontSize, won ? 700 : 600));
    context.textAlign = 'right';
    context.fillStyle = won ? style.accent : '#8b8fa3';
    context.font = display(18, 800);
    const scoreText = match.status === 'completed' && match.team1Id && match.team2Id ? (match.forfeit ? (won ? 'W' : 'FF') : score === null ? (won ? 'W' : 'L') : String(score)) : '';
    if (won && style.neon) glow(context, style.accent, 10);
    context.fillText(scoreText, x + BOX_WIDTH - 12, rowY + BOX_HEIGHT / 4 + 7);
    noGlow(context);
    context.textAlign = 'left';
  };
  // Single round played to points (Bo1): the points (e.g. 10 – 7) say more than 1 – 0.
  const singleRound = match.bestOf === 1 && match.roundScores?.length === 1 ? match.roundScores[0]! : null;
  row(match.team1Id, singleRound ? singleRound.points1 : match.score1, 0);
  row(match.team2Id, singleRound ? singleRound.points2 : match.score2, 1);
  context.strokeStyle = 'rgba(255,255,255,0.08)';
  context.beginPath();
  context.moveTo(x + 8, y + BOX_HEIGHT / 2);
  context.lineTo(x + BOX_WIDTH - 8, y + BOX_HEIGHT / 2);
  context.stroke();
  context.restore();
}

/** Vector crown (no emoji font needed). */
export function drawCrown(context: CanvasContext, centerX: number, centerY: number, width: number, active: boolean): void {
  const height = width * 0.72;
  const left = centerX - width / 2;
  const right = centerX + width / 2;
  const top = centerY - height / 2;
  const bottom = centerY + height / 2;
  context.save();
  if (!active) context.globalAlpha = 0.3;
  if (active) glow(context, 'rgba(250,204,21,0.85)', 28);
  context.beginPath();
  context.moveTo(left + width * 0.06, bottom);
  context.lineTo(left, top + height * 0.28);
  context.lineTo(left + width * 0.27, top + height * 0.55);
  context.lineTo(centerX, top);
  context.lineTo(right - width * 0.27, top + height * 0.55);
  context.lineTo(right, top + height * 0.28);
  context.lineTo(right - width * 0.06, bottom);
  context.closePath();
  context.fillStyle = active ? linearGradient(context, 0, top, 0, bottom, GOLD_GRADIENT) : '#6b6680';
  context.fill();
  noGlow(context);
  context.fillStyle = active ? '#fef9c3' : '#8b8fa3';
  for (const [pointX, pointY] of [
    [left, top + height * 0.28],
    [centerX, top],
    [right, top + height * 0.28],
  ] as const) {
    context.beginPath();
    context.arc(pointX, pointY, width * 0.07, 0, Math.PI * 2);
    context.fill();
  }
  // Band and jewels.
  context.fillStyle = active ? 'rgba(120,53,15,0.55)' : 'rgba(0,0,0,0.3)';
  context.fillRect(left + width * 0.08, bottom - height * 0.22, width * 0.84, height * 0.1);
  context.fillStyle = active ? '#b84dff' : '#4b4660';
  for (const ratio of [0.3, 0.5, 0.7]) {
    context.beginPath();
    context.arc(left + width * ratio, bottom - height * 0.17, width * 0.035, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

function drawChampion(context: CanvasContext, x: number, centerY: number, championId: string | null, names: Map<string, string>, style: BracketStyle): void {
  const active = !!championId;
  const boxY = centerY - 10;
  drawCrown(context, x + CHAMPION_WIDTH / 2, boxY - 52, 86, active);
  context.save();
  if (active) glow(context, 'rgba(250,204,21,0.7)', style.neon ? 30 : 14);
  chamferRect(context, x, boxY, CHAMPION_WIDTH, CHAMPION_HEIGHT, 14);
  context.fillStyle = active ? 'rgba(28,22,8,0.95)' : 'rgba(16,13,28,0.9)';
  context.fill();
  noGlow(context);
  context.strokeStyle = active ? linearGradient(context, x, 0, x + CHAMPION_WIDTH, 0, GOLD_GRADIENT) : 'rgba(255,255,255,0.18)';
  context.lineWidth = active ? 3 : 1.5;
  context.stroke();
  context.textAlign = 'center';
  context.fillStyle = active ? '#facc15' : BRAND.steel;
  context.font = display(16, 900);
  context.fillText('CHAMPION', x + CHAMPION_WIDTH / 2, boxY + 28);
  if (active) {
    const logo = style.logos.get(championId);
    const name = names.get(championId) ?? '?';
    const size = 52;
    if (logo) {
      context.save();
      roundRect(context, x + 18, boxY + 46, size, size, 10);
      context.clip();
      drawContain(context, logo, x + 18, boxY + 46, size, size);
      context.restore();
    }
    context.textAlign = logo ? 'left' : 'center';
    context.fillStyle = BRAND.white;
    glow(context, 'rgba(250,204,21,0.6)', 14);
    fitText(context, name.toUpperCase(), logo ? x + 18 + size + 14 : x + CHAMPION_WIDTH / 2, boxY + 82, logo ? CHAMPION_WIDTH - size - 50 : CHAMPION_WIDTH - 30, 28, (fontSize) => display(fontSize, 900));
    noGlow(context);
  } else {
    context.fillStyle = '#6b6680';
    context.font = body(22, 700);
    context.fillText('À déterminer', x + CHAMPION_WIDTH / 2, boxY + 80);
  }
  context.textAlign = 'left';
  context.restore();
}
