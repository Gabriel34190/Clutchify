import { createCanvas, type Image } from '@napi-rs/canvas';
import type { Match, MatchStage } from '../db/schema.js';
import { DEFAULT_BRACKET_THEME } from './bracketThemes.js';
import { body, chamferRect, display, drawContain, drawCover, fitText, glow, hexToRgba, linearGradient, noGlow, roundRect, type Ctx } from './draw.js';
import { ensureFonts } from './fonts.js';
import { drawLogoFull } from './logo.js';
import { BRAND } from './theme.js';

const BOX_W = 300;
const BOX_H = 80;
const COL_GAP = 70;
const ROW_GAP = 36;
const PAD = 40;
const HEADER = 130;
const LOGO = 30;
const CHAMP_W = 300;
const CHAMP_H = 120;
const GOLD = ['#fef3c7', '#facc15', '#d97706'];

/** Visual options of a bracket image. Everything is optional: defaults give the Clutchify look. */
export interface BracketStyle {
  /** Main colour (boxes, connectors, glow), `#rrggbb`. */
  accent: string;
  /** Backdrop gradient (top, bottom). */
  bg: [string, string];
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
  bg: DEFAULT_BRACKET_THEME.bg,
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

function lbCount(size: number, r: number): number {
  return Math.max(1, size / 2 ** (Math.floor((r + 1) / 2) + 1));
}

/**
 * Renders elimination brackets (single, double, playoffs) as an image, ending with the
 * champion's crown. Positions come from each match's slot in the full bracket, so byes
 * leave clean gaps.
 */
export function renderBracketImage(title: string, matches: Match[], names: Map<string, string>, styleIn: Partial<BracketStyle> = {}): Buffer {
  ensureFonts();
  const style: BracketStyle = { ...DEFAULT_BRACKET_STYLE, ...styleIn };
  const elim = matches.filter((m) => ['main', 'playoff', 'upper', 'lower', 'grand_final', 'grand_final_reset'].includes(m.stage));
  const upper = elim.filter((m) => m.stage === 'main' || m.stage === 'playoff' || m.stage === 'upper');
  const lower = elim.filter((m) => m.stage === 'lower');
  const finals = elim.filter((m) => (m.stage === 'grand_final' || m.stage === 'grand_final_reset') && m.status !== 'cancelled');
  const upperRounds = Math.max(1, ...upper.map((m) => m.round));
  const size = 2 ** upperRounds;
  const sections: Section[] = [
    { title: lower.length ? 'WINNER BRACKET' : null, stages: ['main', 'playoff', 'upper'], size, countFor: (r) => size / 2 ** r, matches: upper },
  ];
  if (lower.length) sections.push({ title: 'LOSER BRACKET', stages: ['lower'], size, countFor: (r) => lbCount(size, r), matches: lower });

  const sectionHeights = sections.map((s) => {
    const maxCount = Math.max(1, ...[...new Set(s.matches.map((m) => m.round))].map((r) => s.countFor(r)));
    return Math.max(maxCount * (BOX_H + ROW_GAP), CHAMP_H + 140) + (s.title ? 50 : 0);
  });
  const lowerRounds = Math.max(0, ...lower.map((m) => m.round));
  const cols = Math.max(upperRounds + finals.length, lowerRounds);
  const bodyH = sectionHeights.reduce((a, b) => a + b, 0);
  const W = PAD * 2 + cols * (BOX_W + COL_GAP) + CHAMP_W;
  const H = HEADER + bodyH + PAD + 40;
  const canvas = createCanvas(Math.max(W, 900), Math.min(H, 8000));
  const ctx = canvas.getContext('2d');
  drawBackdrop(ctx, canvas.width, canvas.height, style);

  // Header.
  drawLogoFull(ctx, PAD, 46, 40);
  ctx.fillStyle = BRAND.white;
  if (style.neon) glow(ctx, hexToRgba(style.accent, 0.8), 18);
  fitText(ctx, title.toUpperCase(), PAD, 104, canvas.width - 2 * PAD - (style.tournamentLogo ? 110 : 0), 32, (s) => display(s, 800));
  noGlow(ctx);
  if (style.tournamentLogo) drawContain(ctx, style.tournamentLogo, canvas.width - PAD - 90, 20, 90, 90);
  ctx.fillStyle = linearGradient(ctx, PAD, 0, canvas.width - PAD, 0, [hexToRgba(style.accent, 0.9), hexToRgba(style.accent, 0)]);
  ctx.fillRect(PAD, 118, canvas.width - 2 * PAD, 2);

  // Layout.
  const pos = new Map<string, { x: number; y: number }>();
  let top = HEADER;
  sections.forEach((s, si) => {
    if (s.title) {
      ctx.fillStyle = style.accent;
      ctx.font = display(20, 800);
      ctx.fillText(s.title, PAD, top + 30);
      top += 50;
    }
    const h = sectionHeights[si]! - (s.title ? 50 : 0);
    for (const m of s.matches) {
      const count = s.countFor(m.round);
      const x = PAD + (m.round - 1) * (BOX_W + COL_GAP);
      const y = top + ((m.position + 0.5) * h) / count - BOX_H / 2;
      pos.set(m.id, { x, y });
    }
    top += h;
  });
  // Grand finals to the right of the upper bracket, vertically centred.
  finals.sort((a, b) => a.round - b.round);
  finals.forEach((m, i) => {
    pos.set(m.id, { x: PAD + (upperRounds + i) * (BOX_W + COL_GAP), y: HEADER + (bodyH - BOX_H) / 2 });
  });

  // Connectors.
  const links: [number, number, number, number][] = [];
  for (const m of elim) {
    const a = pos.get(m.id);
    const b = m.nextMatchId ? pos.get(m.nextMatchId) : undefined;
    if (!a || !b) continue;
    links.push([a.x + BOX_W, a.y + BOX_H / 2, b.x, b.y + (m.nextSlot === 1 ? BOX_H * 0.28 : BOX_H * 0.72)]);
  }
  // The deciding match leads to the champion's crown.
  const decider = finals.length ? finals[finals.length - 1]! : upper.filter((m) => m.round === upperRounds && !m.nextMatchId).sort((a, b) => a.position - b.position)[0];
  const anchor = decider ? pos.get(decider.id) : undefined;
  const champ = anchor ? { x: anchor.x + BOX_W + COL_GAP, cy: anchor.y + BOX_H / 2 } : null;
  if (anchor && champ) links.push([anchor.x + BOX_W, anchor.y + BOX_H / 2, champ.x, champ.cy + 30]);
  drawLinks(ctx, links, style);

  for (const m of elim) {
    const p = pos.get(m.id);
    if (p) drawMatchBox(ctx, m, p.x, p.y, names, style);
  }
  if (champ) drawChampion(ctx, champ.x, champ.cy, style.championId, names, style);
  return canvas.toBuffer('image/png');
}

function drawBackdrop(ctx: Ctx, w: number, h: number, style: BracketStyle): void {
  ctx.fillStyle = linearGradient(ctx, 0, 0, 0, h, style.bg);
  ctx.fillRect(0, 0, w, h);
  if (style.background) {
    drawCover(ctx, style.background, 0, 0, w, h);
    // Darken the picture so names stay readable, keeping a hint of the theme colour.
    ctx.fillStyle = linearGradient(ctx, 0, 0, 0, h, [hexToRgba(style.bg[0], 0.72), hexToRgba(style.bg[1], 0.86)]);
    ctx.fillRect(0, 0, w, h);
  }
  if (style.neon) {
    const halo = ctx.createRadialGradient(w * 0.75, h * 0.5, 20, w * 0.75, h * 0.5, Math.max(w, h) * 0.6);
    halo.addColorStop(0, hexToRgba(style.accent, 0.14));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);
  }
}

function drawLinks(ctx: Ctx, links: [number, number, number, number][], style: BracketStyle): void {
  const path = ([ax, ay, bx, by]: [number, number, number, number]) => {
    const mid = ax + COL_GAP / 2;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(mid, ay);
    ctx.lineTo(mid, by);
    ctx.lineTo(bx, by);
    ctx.stroke();
  };
  ctx.save();
  ctx.lineJoin = 'round';
  if (style.neon) {
    // Glow pass, then a bright core: the classic neon tube.
    glow(ctx, style.accent, 16);
    ctx.strokeStyle = hexToRgba(style.accent, 0.85);
    ctx.lineWidth = 4;
    links.forEach(path);
    noGlow(ctx);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.2;
    links.forEach(path);
  } else {
    ctx.strokeStyle = hexToRgba(style.accent, 0.55);
    ctx.lineWidth = 2.5;
    links.forEach(path);
  }
  ctx.restore();
}

function drawTeamLogo(ctx: Ctx, logo: Image | undefined, name: string | null, x: number, y: number, style: BracketStyle): void {
  ctx.save();
  roundRect(ctx, x, y, LOGO, LOGO, 7);
  ctx.fillStyle = hexToRgba(style.accent, logo ? 0.08 : 0.22);
  ctx.fill();
  if (logo) {
    ctx.clip();
    drawContain(ctx, logo, x + 1, y + 1, LOGO - 2, LOGO - 2);
  } else if (name) {
    ctx.fillStyle = BRAND.white;
    ctx.textAlign = 'center';
    ctx.font = display(13, 900);
    ctx.fillText((name.trim()[0] ?? '?').toUpperCase(), x + LOGO / 2, y + LOGO / 2 + 5);
  }
  ctx.restore();
}

function drawMatchBox(ctx: Ctx, m: Match, x: number, y: number, names: Map<string, string>, style: BracketStyle): void {
  const live = m.status === 'ready' || m.status === 'reported';
  ctx.save();
  if (style.neon) glow(ctx, hexToRgba(style.accent, live ? 0.9 : 0.45), live ? 24 : 10);
  else if (live) glow(ctx, hexToRgba(style.accent, 0.5), 12);
  chamferRect(ctx, x, y, BOX_W, BOX_H, 10);
  ctx.fillStyle = 'rgba(16,13,28,0.94)';
  ctx.fill();
  noGlow(ctx);
  ctx.strokeStyle = live || style.neon ? style.accent : 'rgba(255,255,255,0.14)';
  ctx.lineWidth = live ? 2.5 : style.neon ? 1.6 : 1.5;
  ctx.stroke();
  const label = m.stage === 'grand_final' ? 'GRANDE FINALE' : m.stage === 'grand_final_reset' ? 'REVANCHE' : `#${m.number}`;
  ctx.fillStyle = live ? style.accent : BRAND.steel;
  ctx.font = body(15, 700);
  ctx.fillText(live ? `${label} · EN JEU` : label, x + 6, y - 6);
  const row = (teamId: string | null, score: number | null, i: number) => {
    const ry = y + i * (BOX_H / 2);
    const won = m.status === 'completed' && m.winnerId && teamId === m.winnerId;
    const lost = m.status === 'completed' && m.winnerId && teamId && teamId !== m.winnerId;
    if (won) {
      ctx.fillStyle = linearGradient(ctx, x, 0, x + BOX_W, 0, [hexToRgba(style.accent, 0.38), hexToRgba(style.accent, 0.06)]);
      ctx.fillRect(x + 2, ry + 2, BOX_W - 4, BOX_H / 2 - 4);
    }
    const name = teamId ? (names.get(teamId) ?? '?') : null;
    if (teamId) {
      ctx.save();
      if (lost) ctx.globalAlpha = 0.45;
      drawTeamLogo(ctx, style.logos.get(teamId), name, x + 8, ry + (BOX_H / 2 - LOGO) / 2, style);
      ctx.restore();
    }
    ctx.fillStyle = teamId ? (lost ? '#6b6680' : BRAND.white) : '#4b4660';
    fitText(ctx, name ?? 'À déterminer', x + (teamId ? 8 + LOGO + 10 : 12), ry + BOX_H / 4 + 8, BOX_W - LOGO - 90, 22, (s) => body(s, won ? 700 : 600));
    ctx.textAlign = 'right';
    ctx.fillStyle = won ? style.accent : '#8b8fa3';
    ctx.font = display(18, 800);
    const txt = m.status === 'completed' && m.team1Id && m.team2Id ? (m.forfeit ? (won ? 'W' : 'FF') : score === null ? (won ? 'W' : 'L') : String(score)) : '';
    if (won && style.neon) glow(ctx, style.accent, 10);
    ctx.fillText(txt, x + BOX_W - 12, ry + BOX_H / 4 + 7);
    noGlow(ctx);
    ctx.textAlign = 'left';
  };
  row(m.team1Id, m.score1, 0);
  row(m.team2Id, m.score2, 1);
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.beginPath();
  ctx.moveTo(x + 8, y + BOX_H / 2);
  ctx.lineTo(x + BOX_W - 8, y + BOX_H / 2);
  ctx.stroke();
  ctx.restore();
}

/** Vector crown (no emoji font needed). */
export function drawCrown(ctx: Ctx, cx: number, cy: number, w: number, active: boolean): void {
  const h = w * 0.72;
  const L = cx - w / 2;
  const R = cx + w / 2;
  const T = cy - h / 2;
  const B = cy + h / 2;
  ctx.save();
  if (!active) ctx.globalAlpha = 0.3;
  if (active) glow(ctx, 'rgba(250,204,21,0.85)', 28);
  ctx.beginPath();
  ctx.moveTo(L + w * 0.06, B);
  ctx.lineTo(L, T + h * 0.28);
  ctx.lineTo(L + w * 0.27, T + h * 0.55);
  ctx.lineTo(cx, T);
  ctx.lineTo(R - w * 0.27, T + h * 0.55);
  ctx.lineTo(R, T + h * 0.28);
  ctx.lineTo(R - w * 0.06, B);
  ctx.closePath();
  ctx.fillStyle = active ? linearGradient(ctx, 0, T, 0, B, GOLD) : '#6b6680';
  ctx.fill();
  noGlow(ctx);
  ctx.fillStyle = active ? '#fef9c3' : '#8b8fa3';
  for (const [px, py] of [
    [L, T + h * 0.28],
    [cx, T],
    [R, T + h * 0.28],
  ] as const) {
    ctx.beginPath();
    ctx.arc(px, py, w * 0.07, 0, Math.PI * 2);
    ctx.fill();
  }
  // Band and jewels.
  ctx.fillStyle = active ? 'rgba(120,53,15,0.55)' : 'rgba(0,0,0,0.3)';
  ctx.fillRect(L + w * 0.08, B - h * 0.22, w * 0.84, h * 0.1);
  ctx.fillStyle = active ? '#b84dff' : '#4b4660';
  for (const k of [0.3, 0.5, 0.7]) {
    ctx.beginPath();
    ctx.arc(L + w * k, B - h * 0.17, w * 0.035, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawChampion(ctx: Ctx, x: number, cy: number, championId: string | null, names: Map<string, string>, style: BracketStyle): void {
  const active = !!championId;
  const boxY = cy - 10;
  drawCrown(ctx, x + CHAMP_W / 2, boxY - 52, 86, active);
  ctx.save();
  if (active) glow(ctx, 'rgba(250,204,21,0.7)', style.neon ? 30 : 14);
  chamferRect(ctx, x, boxY, CHAMP_W, CHAMP_H, 14);
  ctx.fillStyle = active ? 'rgba(28,22,8,0.95)' : 'rgba(16,13,28,0.9)';
  ctx.fill();
  noGlow(ctx);
  ctx.strokeStyle = active ? linearGradient(ctx, x, 0, x + CHAMP_W, 0, GOLD) : 'rgba(255,255,255,0.18)';
  ctx.lineWidth = active ? 3 : 1.5;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = active ? '#facc15' : BRAND.steel;
  ctx.font = display(16, 900);
  ctx.fillText('CHAMPION', x + CHAMP_W / 2, boxY + 28);
  if (active) {
    const logo = style.logos.get(championId);
    const name = names.get(championId) ?? '?';
    const size = 52;
    if (logo) {
      ctx.save();
      roundRect(ctx, x + 18, boxY + 46, size, size, 10);
      ctx.clip();
      drawContain(ctx, logo, x + 18, boxY + 46, size, size);
      ctx.restore();
    }
    ctx.textAlign = logo ? 'left' : 'center';
    ctx.fillStyle = BRAND.white;
    glow(ctx, 'rgba(250,204,21,0.6)', 14);
    fitText(ctx, name.toUpperCase(), logo ? x + 18 + size + 14 : x + CHAMP_W / 2, boxY + 82, logo ? CHAMP_W - size - 50 : CHAMP_W - 30, 28, (s) => display(s, 900));
    noGlow(ctx);
  } else {
    ctx.fillStyle = '#6b6680';
    ctx.font = body(22, 700);
    ctx.fillText('À déterminer', x + CHAMP_W / 2, boxY + 80);
  }
  ctx.textAlign = 'left';
  ctx.restore();
}
