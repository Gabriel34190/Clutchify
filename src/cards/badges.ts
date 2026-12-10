import { createCanvas } from '@napi-rs/canvas';
import type { AchievementDef, BadgeIcon } from '../services/achievementCatalog.js';
import { body, display, fitText, glow, hexPath, hexToRgba, linearGradient, noGlow, roundRect, type Ctx } from './draw.js';
import { ensureFonts } from './fonts.js';
import { drawLogoFull } from './logo.js';
import { BRAND } from './theme.js';

/** Vector icons (drawn in a 100x100 box centred on 0,0). */
export function drawIcon(ctx: Ctx, icon: BadgeIcon, cx: number, cy: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(size / 100, size / 100);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 7;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const star = (r1: number, r2: number, n = 5) => {
    ctx.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const r = i % 2 === 0 ? r1 : r2;
      const a = (Math.PI / n) * i - Math.PI / 2;
      if (i === 0) ctx.moveTo(r * Math.cos(a), r * Math.sin(a));
      else ctx.lineTo(r * Math.cos(a), r * Math.sin(a));
    }
    ctx.closePath();
    ctx.fill();
  };
  switch (icon) {
    case 'trophy':
      ctx.beginPath();
      ctx.moveTo(-28, -38);
      ctx.lineTo(28, -38);
      ctx.lineTo(24, 0);
      ctx.quadraticCurveTo(0, 22, -24, 0);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-30, -20, 14, Math.PI * 0.5, Math.PI * 1.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(30, -20, 14, Math.PI * 1.5, Math.PI * 0.5);
      ctx.stroke();
      ctx.fillRect(-6, 12, 12, 16);
      ctx.fillRect(-22, 28, 44, 10);
      break;
    case 'medal':
      ctx.beginPath();
      ctx.moveTo(-22, -42);
      ctx.lineTo(-6, -8);
      ctx.lineTo(6, -8);
      ctx.lineTo(22, -42);
      ctx.lineTo(10, -42);
      ctx.lineTo(0, -20);
      ctx.lineTo(-10, -42);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 16, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.arc(0, 16, 15, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'star':
      star(42, 18);
      break;
    case 'crown':
      ctx.beginPath();
      ctx.moveTo(-40, 26);
      ctx.lineTo(-44, -26);
      ctx.lineTo(-20, -2);
      ctx.lineTo(0, -38);
      ctx.lineTo(20, -2);
      ctx.lineTo(44, -26);
      ctx.lineTo(40, 26);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-40, 30, 80, 10);
      break;
    case 'flame':
      ctx.beginPath();
      ctx.moveTo(0, -44);
      ctx.bezierCurveTo(30, -12, 34, 6, 30, 18);
      ctx.bezierCurveTo(24, 40, -24, 40, -30, 18);
      ctx.bezierCurveTo(-34, 4, -22, -10, -12, -16);
      ctx.bezierCurveTo(-12, -4, -6, 4, 2, 6);
      ctx.bezierCurveTo(4, -10, -4, -28, 0, -44);
      ctx.closePath();
      ctx.fill();
      break;
    case 'bolt':
      ctx.beginPath();
      ctx.moveTo(10, -46);
      ctx.lineTo(-26, 6);
      ctx.lineTo(-2, 6);
      ctx.lineTo(-12, 46);
      ctx.lineTo(26, -8);
      ctx.lineTo(2, -8);
      ctx.closePath();
      ctx.fill();
      break;
    case 'shield':
      ctx.beginPath();
      ctx.moveTo(0, -44);
      ctx.lineTo(36, -30);
      ctx.quadraticCurveTo(36, 22, 0, 44);
      ctx.quadraticCurveTo(-36, 22, -36, -30);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.moveTo(-14, 0);
      ctx.lineTo(-2, 12);
      ctx.lineTo(18, -12);
      ctx.stroke();
      break;
    case 'ticket':
      ctx.beginPath();
      ctx.moveTo(-42, -24);
      ctx.lineTo(42, -24);
      ctx.lineTo(42, -8);
      ctx.arc(42, 0, 8, -Math.PI / 2, Math.PI / 2, true);
      ctx.lineTo(42, 24);
      ctx.lineTo(-42, 24);
      ctx.lineTo(-42, 8);
      ctx.arc(-42, 0, 8, Math.PI / 2, -Math.PI / 2, true);
      ctx.closePath();
      ctx.fill();
      break;
    case 'target':
      for (const [r, fill] of [
        [42, true],
        [30, false],
        [18, true],
      ] as const) {
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        if (fill) ctx.fill();
        else {
          ctx.save();
          ctx.fillStyle = 'rgba(0,0,0,0.45)';
          ctx.fill();
          ctx.restore();
        }
      }
      break;
    case 'gem':
      ctx.beginPath();
      ctx.moveTo(-40, -14);
      ctx.lineTo(-22, -36);
      ctx.lineTo(22, -36);
      ctx.lineTo(40, -14);
      ctx.lineTo(0, 42);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.3)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-40, -14);
      ctx.lineTo(40, -14);
      ctx.moveTo(-12, -14);
      ctx.lineTo(0, 42);
      ctx.lineTo(12, -14);
      ctx.stroke();
      break;
  }
  ctx.restore();
}

/** A single hexagonal badge. */
export function drawBadge(ctx: Ctx, def: Pick<AchievementDef, 'color' | 'icon'>, cx: number, cy: number, r: number, locked = false): void {
  ctx.save();
  const color = locked ? '#3f3a52' : def.color;
  if (!locked) glow(ctx, hexToRgba(def.color, 0.6), r * 0.5);
  hexPath(ctx, cx, cy, r);
  ctx.fillStyle = linearGradient(ctx, cx, cy - r, cx, cy + r, [hexToRgba(color, 0.95), hexToRgba(color, 0.55), '#0b0a10']);
  ctx.fill();
  noGlow(ctx);
  ctx.lineWidth = r * 0.09;
  ctx.strokeStyle = linearGradient(ctx, cx - r, cy - r, cx + r, cy + r, locked ? ['#555', '#333'] : ['#ffffff', color, '#ffffff']);
  hexPath(ctx, cx, cy, r * 0.93);
  ctx.stroke();
  hexPath(ctx, cx, cy, r * 0.74);
  ctx.fillStyle = 'rgba(7,6,11,0.55)';
  ctx.fill();
  drawIcon(ctx, def.icon, cx, cy, r * 0.82, locked ? '#5b5570' : '#ffffff');
  ctx.restore();
}

export interface BadgeGridItem {
  def: AchievementDef;
  count: number;
}

/** Collection image: earned badges with count, then locked automatic ones. */
export async function renderBadgeGrid(title: string, items: BadgeGridItem[], locked: AchievementDef[] = []): Promise<Buffer> {
  ensureFonts();
  const all = [...items.map((i) => ({ ...i, locked: false })), ...locked.map((def) => ({ def, count: 0, locked: true }))];
  const cols = 4;
  const cellW = 260;
  const cellH = 250;
  const rows = Math.max(1, Math.ceil(all.length / cols));
  const W = cols * cellW + 80;
  const H = 170 + rows * cellH + 30;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = linearGradient(ctx, 0, 0, 0, H, ['#160f26', BRAND.black]);
  ctx.fillRect(0, 0, W, H);
  drawLogoFull(ctx, 40, 50, 46);
  ctx.fillStyle = BRAND.white;
  fitText(ctx, title.toUpperCase(), 40, 130, W - 80, 34, (s) => display(s, 800));
  all.forEach((it, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cx = 40 + col * cellW + cellW / 2;
    const cy = 170 + row * cellH + 85;
    drawBadge(ctx, it.def, cx, cy, 70, it.locked);
    ctx.textAlign = 'center';
    ctx.fillStyle = it.locked ? '#6b6680' : BRAND.white;
    fitText(ctx, it.def.name, cx, cy + 112, cellW - 20, 26, (s) => body(s, 700));
    if (!it.locked && it.count > 1) {
      ctx.fillStyle = it.def.color;
      roundRect(ctx, cx + 38, cy - 78, 52, 32, 16);
      ctx.fill();
      ctx.fillStyle = BRAND.black;
      ctx.font = display(18, 900);
      ctx.fillText(`×${it.count}`, cx + 64, cy - 55);
    }
    ctx.textAlign = 'left';
  });
  if (all.length === 0) {
    ctx.fillStyle = BRAND.steel;
    ctx.font = body(28, 600);
    ctx.fillText('Aucun badge pour le moment.', 40, 230);
  }
  return canvas.toBuffer('image/png');
}
