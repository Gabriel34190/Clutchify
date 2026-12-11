import { BRAND } from './theme.js';
import { display, glow, linearGradient, noGlow, type CanvasContext } from './draw.js';

/**
 * Clutchify logo, drawn as vectors so it is crisp at any size: an open hexagonal "C"
 * pierced by a lightning bolt (the clutch moment).
 */
export function drawLogoMark(context: CanvasContext, centerX: number, centerY: number, size: number, options: { glow?: boolean } = {}): void {
  const radius = size / 2;
  context.save();
  context.translate(centerX, centerY);
  if (options.glow !== false) glow(context, BRAND.violetElectric, size * 0.25);
  const gradient = linearGradient(context, -radius, -radius, radius, radius, ['#d8b4fe', BRAND.violetElectric, BRAND.violetDeep]);
  context.strokeStyle = gradient;
  context.lineWidth = size * 0.13;
  context.lineJoin = 'miter';
  context.beginPath();
  // Hexagon with an opening on the right side ("C").
  const corners = [0, 1, 2, 3, 4, 5].map((corner) => {
    const angle = (Math.PI / 3) * corner - Math.PI / 2;
    return [radius * 0.82 * Math.cos(angle), radius * 0.82 * Math.sin(angle)] as const;
  });
  context.moveTo(corners[1]![0] * 0.55 + corners[0]![0] * 0.45, corners[1]![1] * 0.55 + corners[0]![1] * 0.45);
  context.lineTo(...corners[0]!);
  context.lineTo(...corners[5]!);
  context.lineTo(...corners[4]!);
  context.lineTo(...corners[3]!);
  context.lineTo(...corners[2]!);
  context.lineTo(corners[1]![0] * 0.55 + corners[2]![0] * 0.45, corners[1]![1] * 0.55 + corners[2]![1] * 0.45);
  context.stroke();
  // Lightning bolt.
  context.fillStyle = BRAND.white;
  glow(context, '#e9d5ff', size * 0.15);
  context.beginPath();
  context.moveTo(radius * 0.12, -radius * 0.62);
  context.lineTo(-radius * 0.3, radius * 0.08);
  context.lineTo(-radius * 0.02, radius * 0.08);
  context.lineTo(-radius * 0.14, radius * 0.62);
  context.lineTo(radius * 0.32, -radius * 0.1);
  context.lineTo(radius * 0.04, -radius * 0.1);
  context.closePath();
  context.fill();
  noGlow(context);
  context.restore();
}

/** Logo mark + wordmark, left-aligned at (x, baseline-centered y). */
export function drawLogoFull(context: CanvasContext, x: number, centerY: number, height: number, color: string = BRAND.white): number {
  drawLogoMark(context, x + height / 2, centerY, height, { glow: true });
  context.fillStyle = color;
  context.font = display(height * 0.48, 900);
  context.textBaseline = 'middle';
  context.fillText('CLUTCHIFY', x + height * 1.15, centerY + height * 0.03);
  const wordmarkWidth = context.measureText('CLUTCHIFY').width;
  context.textBaseline = 'alphabetic';
  return height * 1.15 + wordmarkWidth;
}
