import { createCanvas } from '@napi-rs/canvas';
import type { Match, MatchStage } from '../db/schema.js';
import { body, chamferRect, display, fitText, glow, linearGradient, noGlow, type Ctx } from './draw.js';
import { ensureFonts } from './fonts.js';
import { drawLogoFull } from './logo.js';
import { BRAND } from './theme.js';

const BOX_W = 280;
const BOX_H = 72;
const COL_GAP = 70;
const ROW_GAP = 36;
const PAD = 40;
const HEADER = 120;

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
 * Renders elimination brackets (single, double, playoffs) as an image.
 * Positions come from each match's slot in the full bracket, so byes leave clean gaps.
 */
export function renderBracketImage(title: string, matches: Match[], names: Map<string, string>): Buffer {
  ensureFonts();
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
    return maxCount * (BOX_H + ROW_GAP) + (s.title ? 50 : 0);
  });
  const lowerRounds = Math.max(0, ...lower.map((m) => m.round));
  const cols = Math.max(upperRounds + (finals.length ? finals.length : 0), lowerRounds);
  const W = PAD * 2 + cols * (BOX_W + COL_GAP);
  const H = HEADER + sectionHeights.reduce((a, b) => a + b, 0) + PAD + 40;
  const canvas = createCanvas(Math.max(W, 900), Math.min(H, 8000));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = linearGradient(ctx, 0, 0, 0, H, ['#140e22', BRAND.black]);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawLogoFull(ctx, PAD, 46, 40);
  ctx.fillStyle = BRAND.white;
  fitText(ctx, title.toUpperCase(), PAD, 102, canvas.width - 2 * PAD, 30, (s) => display(s, 800));

  const pos = new Map<string, { x: number; y: number }>();
  let top = HEADER;
  sections.forEach((s, si) => {
    if (s.title) {
      ctx.fillStyle = BRAND.violetBright;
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
    pos.set(m.id, { x: PAD + (upperRounds + i) * (BOX_W + COL_GAP), y: HEADER + (sectionHeights.reduce((a, b) => a + b, 0) - BOX_H) / 2 });
  });

  // Connectors.
  ctx.strokeStyle = 'rgba(168,85,247,0.45)';
  ctx.lineWidth = 2.5;
  for (const m of elim) {
    const a = pos.get(m.id);
    const b = m.nextMatchId ? pos.get(m.nextMatchId) : undefined;
    if (!a || !b) continue;
    const ax = a.x + BOX_W;
    const ay = a.y + BOX_H / 2;
    const bx = b.x;
    const by = b.y + (m.nextSlot === 1 ? BOX_H * 0.28 : BOX_H * 0.72);
    const mid = ax + COL_GAP / 2;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(mid, ay);
    ctx.lineTo(mid, by);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }

  for (const m of elim) {
    const p = pos.get(m.id);
    if (p) drawMatchBox(ctx, m, p.x, p.y, names);
  }
  return canvas.toBuffer('image/png');
}

function drawMatchBox(ctx: Ctx, m: Match, x: number, y: number, names: Map<string, string>): void {
  const live = m.status === 'ready' || m.status === 'reported';
  ctx.save();
  if (live) glow(ctx, 'rgba(184,77,255,0.7)', 18);
  chamferRect(ctx, x, y, BOX_W, BOX_H, 10);
  ctx.fillStyle = '#17132a';
  ctx.fill();
  noGlow(ctx);
  ctx.strokeStyle = live ? BRAND.violetElectric : 'rgba(255,255,255,0.12)';
  ctx.lineWidth = live ? 2.5 : 1.5;
  ctx.stroke();
  const label = m.stage === 'grand_final' ? 'GRANDE FINALE' : m.stage === 'grand_final_reset' ? 'REVANCHE' : `#${m.number}`;
  ctx.fillStyle = BRAND.steel;
  ctx.font = body(15, 700);
  ctx.fillText(label, x + 6, y - 6);
  const row = (teamId: string | null, score: number | null, i: number) => {
    const ry = y + i * (BOX_H / 2);
    const won = m.status === 'completed' && m.winnerId && teamId === m.winnerId;
    const lost = m.status === 'completed' && m.winnerId && teamId && teamId !== m.winnerId;
    if (won) {
      ctx.fillStyle = 'rgba(168,85,247,0.25)';
      ctx.fillRect(x + 2, ry + 2, BOX_W - 4, BOX_H / 2 - 4);
    }
    ctx.fillStyle = teamId ? (lost ? '#6b6680' : BRAND.white) : '#4b4660';
    fitText(ctx, teamId ? (names.get(teamId) ?? '?') : 'À déterminer', x + 12, ry + BOX_H / 4 + 8, BOX_W - 70, 22, (s) => body(s, won ? 700 : 600));
    ctx.textAlign = 'right';
    ctx.fillStyle = won ? BRAND.violetBright : '#8b8fa3';
    ctx.font = display(18, 800);
    const txt = m.status === 'completed' && m.team1Id && m.team2Id ? (m.forfeit ? (won ? 'W' : 'FF') : score === null ? (won ? 'W' : 'L') : String(score)) : '';
    ctx.fillText(txt, x + BOX_W - 12, ry + BOX_H / 4 + 7);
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
