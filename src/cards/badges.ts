import { createCanvas } from '@napi-rs/canvas';
import type { AchievementDefinition, BadgeIcon } from '../services/achievementCatalog.js';
import { body, display, fitText, glow, hexPath, hexToRgba, linearGradient, noGlow, roundRect, type CanvasContext } from './draw.js';
import { ensureFonts } from './fonts.js';
import { drawLogoFull } from './logo.js';
import { BRAND } from './theme.js';

/** Vector icons (drawn in a 100x100 box centred on 0,0). */
export function drawIcon(context: CanvasContext, icon: BadgeIcon, centerX: number, centerY: number, size: number, color: string): void {
  context.save();
  context.translate(centerX, centerY);
  context.scale(size / 100, size / 100);
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = 7;
  context.lineJoin = 'round';
  context.lineCap = 'round';
  const star = (outerRadius: number, innerRadius: number, points = 5) => {
    context.beginPath();
    for (let vertex = 0; vertex < points * 2; vertex++) {
      const radius = vertex % 2 === 0 ? outerRadius : innerRadius;
      const angle = (Math.PI / points) * vertex - Math.PI / 2;
      if (vertex === 0) context.moveTo(radius * Math.cos(angle), radius * Math.sin(angle));
      else context.lineTo(radius * Math.cos(angle), radius * Math.sin(angle));
    }
    context.closePath();
    context.fill();
  };
  switch (icon) {
    case 'trophy':
      context.beginPath();
      context.moveTo(-28, -38);
      context.lineTo(28, -38);
      context.lineTo(24, 0);
      context.quadraticCurveTo(0, 22, -24, 0);
      context.closePath();
      context.fill();
      context.beginPath();
      context.arc(-30, -20, 14, Math.PI * 0.5, Math.PI * 1.5);
      context.stroke();
      context.beginPath();
      context.arc(30, -20, 14, Math.PI * 1.5, Math.PI * 0.5);
      context.stroke();
      context.fillRect(-6, 12, 12, 16);
      context.fillRect(-22, 28, 44, 10);
      break;
    case 'medal':
      context.beginPath();
      context.moveTo(-22, -42);
      context.lineTo(-6, -8);
      context.lineTo(6, -8);
      context.lineTo(22, -42);
      context.lineTo(10, -42);
      context.lineTo(0, -20);
      context.lineTo(-10, -42);
      context.closePath();
      context.fill();
      context.beginPath();
      context.arc(0, 16, 26, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = 'rgba(0,0,0,0.35)';
      context.beginPath();
      context.arc(0, 16, 15, 0, Math.PI * 2);
      context.fill();
      break;
    case 'star':
      star(42, 18);
      break;
    case 'crown':
      context.beginPath();
      context.moveTo(-40, 26);
      context.lineTo(-44, -26);
      context.lineTo(-20, -2);
      context.lineTo(0, -38);
      context.lineTo(20, -2);
      context.lineTo(44, -26);
      context.lineTo(40, 26);
      context.closePath();
      context.fill();
      context.fillRect(-40, 30, 80, 10);
      break;
    case 'flame':
      context.beginPath();
      context.moveTo(0, -44);
      context.bezierCurveTo(30, -12, 34, 6, 30, 18);
      context.bezierCurveTo(24, 40, -24, 40, -30, 18);
      context.bezierCurveTo(-34, 4, -22, -10, -12, -16);
      context.bezierCurveTo(-12, -4, -6, 4, 2, 6);
      context.bezierCurveTo(4, -10, -4, -28, 0, -44);
      context.closePath();
      context.fill();
      break;
    case 'bolt':
      context.beginPath();
      context.moveTo(10, -46);
      context.lineTo(-26, 6);
      context.lineTo(-2, 6);
      context.lineTo(-12, 46);
      context.lineTo(26, -8);
      context.lineTo(2, -8);
      context.closePath();
      context.fill();
      break;
    case 'shield':
      context.beginPath();
      context.moveTo(0, -44);
      context.lineTo(36, -30);
      context.quadraticCurveTo(36, 22, 0, 44);
      context.quadraticCurveTo(-36, 22, -36, -30);
      context.closePath();
      context.fill();
      context.strokeStyle = 'rgba(0,0,0,0.35)';
      context.beginPath();
      context.moveTo(-14, 0);
      context.lineTo(-2, 12);
      context.lineTo(18, -12);
      context.stroke();
      break;
    case 'ticket':
      context.beginPath();
      context.moveTo(-42, -24);
      context.lineTo(42, -24);
      context.lineTo(42, -8);
      context.arc(42, 0, 8, -Math.PI / 2, Math.PI / 2, true);
      context.lineTo(42, 24);
      context.lineTo(-42, 24);
      context.lineTo(-42, 8);
      context.arc(-42, 0, 8, Math.PI / 2, -Math.PI / 2, true);
      context.closePath();
      context.fill();
      break;
    case 'target':
      for (const [radius, fill] of [
        [42, true],
        [30, false],
        [18, true],
      ] as const) {
        context.beginPath();
        context.arc(0, 0, radius, 0, Math.PI * 2);
        if (fill) context.fill();
        else {
          context.save();
          context.fillStyle = 'rgba(0,0,0,0.45)';
          context.fill();
          context.restore();
        }
      }
      break;
    case 'gem':
      context.beginPath();
      context.moveTo(-40, -14);
      context.lineTo(-22, -36);
      context.lineTo(22, -36);
      context.lineTo(40, -14);
      context.lineTo(0, 42);
      context.closePath();
      context.fill();
      context.strokeStyle = 'rgba(0,0,0,0.3)';
      context.lineWidth = 4;
      context.beginPath();
      context.moveTo(-40, -14);
      context.lineTo(40, -14);
      context.moveTo(-12, -14);
      context.lineTo(0, 42);
      context.lineTo(12, -14);
      context.stroke();
      break;
  }
  context.restore();
}

/** A single hexagonal badge. */
export function drawBadge(context: CanvasContext, definition: Pick<AchievementDefinition, 'color' | 'icon'>, centerX: number, centerY: number, radius: number, locked = false): void {
  context.save();
  const color = locked ? '#3f3a52' : definition.color;
  if (!locked) glow(context, hexToRgba(definition.color, 0.6), radius * 0.5);
  hexPath(context, centerX, centerY, radius);
  context.fillStyle = linearGradient(context, centerX, centerY - radius, centerX, centerY + radius, [hexToRgba(color, 0.95), hexToRgba(color, 0.55), '#0b0a10']);
  context.fill();
  noGlow(context);
  context.lineWidth = radius * 0.09;
  context.strokeStyle = linearGradient(context, centerX - radius, centerY - radius, centerX + radius, centerY + radius, locked ? ['#555', '#333'] : ['#ffffff', color, '#ffffff']);
  hexPath(context, centerX, centerY, radius * 0.93);
  context.stroke();
  hexPath(context, centerX, centerY, radius * 0.74);
  context.fillStyle = 'rgba(7,6,11,0.55)';
  context.fill();
  drawIcon(context, definition.icon, centerX, centerY, radius * 0.82, locked ? '#5b5570' : '#ffffff');
  context.restore();
}

export interface BadgeGridItem {
  definition: AchievementDefinition;
  count: number;
}

/** Collection image: earned badges with count, then locked automatic ones. */
export async function renderBadgeGrid(title: string, items: BadgeGridItem[], locked: AchievementDefinition[] = []): Promise<Buffer> {
  ensureFonts();
  const all = [...items.map((item) => ({ ...item, locked: false })), ...locked.map((definition) => ({ definition, count: 0, locked: true }))];
  const columnCount = 4;
  const cellWidth = 260;
  const cellHeight = 250;
  const rows = Math.max(1, Math.ceil(all.length / columnCount));
  const imageWidth = columnCount * cellWidth + 80;
  const imageHeight = 170 + rows * cellHeight + 30;
  const canvas = createCanvas(imageWidth, imageHeight);
  const context = canvas.getContext('2d');
  context.fillStyle = linearGradient(context, 0, 0, 0, imageHeight, ['#160f26', BRAND.black]);
  context.fillRect(0, 0, imageWidth, imageHeight);
  drawLogoFull(context, 40, 50, 46);
  context.fillStyle = BRAND.white;
  fitText(context, title.toUpperCase(), 40, 130, imageWidth - 80, 34, (fontSize) => display(fontSize, 800));
  all.forEach((badge, index) => {
    const column = index % columnCount;
    const row = Math.floor(index / columnCount);
    const centerX = 40 + column * cellWidth + cellWidth / 2;
    const centerY = 170 + row * cellHeight + 85;
    drawBadge(context, badge.definition, centerX, centerY, 70, badge.locked);
    context.textAlign = 'center';
    context.fillStyle = badge.locked ? '#6b6680' : BRAND.white;
    fitText(context, badge.definition.name, centerX, centerY + 112, cellWidth - 20, 26, (fontSize) => body(fontSize, 700));
    if (!badge.locked && badge.count > 1) {
      context.fillStyle = badge.definition.color;
      roundRect(context, centerX + 38, centerY - 78, 52, 32, 16);
      context.fill();
      context.fillStyle = BRAND.black;
      context.font = display(18, 900);
      context.fillText(`×${badge.count}`, centerX + 64, centerY - 55);
    }
    context.textAlign = 'left';
  });
  if (all.length === 0) {
    context.fillStyle = BRAND.steel;
    context.font = body(28, 600);
    context.fillText('Aucun badge pour le moment.', 40, 230);
  }
  return canvas.toBuffer('image/png');
}
