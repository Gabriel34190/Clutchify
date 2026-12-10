import { BRAND } from './theme.js';
import { display, glow, linearGradient, noGlow, type Ctx } from './draw.js';

/**
 * Clutchify logo, drawn as vectors so it is crisp at any size: an open hexagonal "C"
 * pierced by a lightning bolt (the clutch moment).
 */
export function drawLogoMark(ctx: Ctx, cx: number, cy: number, size: number, opts: { glow?: boolean } = {}): void {
  const r = size / 2;
  ctx.save();
  ctx.translate(cx, cy);
  if (opts.glow !== false) glow(ctx, BRAND.violetElectric, size * 0.25);
  const g = linearGradient(ctx, -r, -r, r, r, ['#d8b4fe', BRAND.violetElectric, BRAND.violetDeep]);
  ctx.strokeStyle = g;
  ctx.lineWidth = size * 0.13;
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  // Hexagon with an opening on the right side ("C").
  const pts = [0, 1, 2, 3, 4, 5].map((i) => {
    const a = (Math.PI / 3) * i - Math.PI / 2;
    return [r * 0.82 * Math.cos(a), r * 0.82 * Math.sin(a)] as const;
  });
  ctx.moveTo(pts[1]![0] * 0.55 + pts[0]![0] * 0.45, pts[1]![1] * 0.55 + pts[0]![1] * 0.45);
  ctx.lineTo(...pts[0]!);
  ctx.lineTo(...pts[5]!);
  ctx.lineTo(...pts[4]!);
  ctx.lineTo(...pts[3]!);
  ctx.lineTo(...pts[2]!);
  ctx.lineTo(pts[1]![0] * 0.55 + pts[2]![0] * 0.45, pts[1]![1] * 0.55 + pts[2]![1] * 0.45);
  ctx.stroke();
  // Lightning bolt.
  ctx.fillStyle = BRAND.white;
  glow(ctx, '#e9d5ff', size * 0.15);
  ctx.beginPath();
  ctx.moveTo(r * 0.12, -r * 0.62);
  ctx.lineTo(-r * 0.3, r * 0.08);
  ctx.lineTo(-r * 0.02, r * 0.08);
  ctx.lineTo(-r * 0.14, r * 0.62);
  ctx.lineTo(r * 0.32, -r * 0.1);
  ctx.lineTo(r * 0.04, -r * 0.1);
  ctx.closePath();
  ctx.fill();
  noGlow(ctx);
  ctx.restore();
}

/** Logo mark + wordmark, left-aligned at (x, baseline-centered y). */
export function drawLogoFull(ctx: Ctx, x: number, cy: number, height: number, color: string = BRAND.white): number {
  drawLogoMark(ctx, x + height / 2, cy, height, { glow: true });
  ctx.fillStyle = color;
  ctx.font = display(height * 0.48, 900);
  ctx.textBaseline = 'middle';
  ctx.fillText('CLUTCHIFY', x + height * 1.15, cy + height * 0.03);
  const w = ctx.measureText('CLUTCHIFY').width;
  ctx.textBaseline = 'alphabetic';
  return height * 1.15 + w;
}
