import { loadImage, type Image, type SKRSContext2D } from '@napi-rs/canvas';
import { FONT_BODY, FONT_DISPLAY } from './fonts.js';
import { BRAND } from './theme.js';

export type CanvasContext = SKRSContext2D;

export function roundRect(context: CanvasContext, x: number, y: number, width: number, height: number, radius: number): void {
  const cornerRadius = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + cornerRadius, y);
  context.arcTo(x + width, y, x + width, y + height, cornerRadius);
  context.arcTo(x + width, y + height, x, y + height, cornerRadius);
  context.arcTo(x, y + height, x, y, cornerRadius);
  context.arcTo(x, y, x + width, y, cornerRadius);
  context.closePath();
}

/** Angular "esport" panel with cut corners. */
export function chamferRect(context: CanvasContext, x: number, y: number, width: number, height: number, cut: number): void {
  context.beginPath();
  context.moveTo(x + cut, y);
  context.lineTo(x + width - cut, y);
  context.lineTo(x + width, y + cut);
  context.lineTo(x + width, y + height - cut);
  context.lineTo(x + width - cut, y + height);
  context.lineTo(x + cut, y + height);
  context.lineTo(x, y + height - cut);
  context.lineTo(x, y + cut);
  context.closePath();
}

export function hexPath(context: CanvasContext, centerX: number, centerY: number, radius: number, rotation = 0): void {
  context.beginPath();
  for (let corner = 0; corner < 6; corner++) {
    const angle = rotation + (Math.PI / 3) * corner - Math.PI / 2;
    const pointX = centerX + radius * Math.cos(angle);
    const pointY = centerY + radius * Math.sin(angle);
    if (corner === 0) context.moveTo(pointX, pointY);
    else context.lineTo(pointX, pointY);
  }
  context.closePath();
}

export function linearGradient(context: CanvasContext, startX: number, startY: number, endX: number, endY: number, stops: string[]) {
  const gradient = context.createLinearGradient(startX, startY, endX, endY);
  stops.forEach((color, index) => gradient.addColorStop(stops.length === 1 ? 0 : index / (stops.length - 1), color));
  return gradient;
}

export function glow(context: CanvasContext, color: string, blur: number): void {
  context.shadowColor = color;
  context.shadowBlur = blur;
  context.shadowOffsetX = 0;
  context.shadowOffsetY = 0;
}

export function noGlow(context: CanvasContext): void {
  context.shadowColor = 'transparent';
  context.shadowBlur = 0;
}

export function display(size: number, weight = 800): string {
  return `${weight} ${size}px ${FONT_DISPLAY}`;
}

export function body(size: number, weight = 600): string {
  return `${weight} ${size}px ${FONT_BODY}`;
}

/** Draws text shrinking the font until it fits `maxWidth`. */
export function fitText(
  context: CanvasContext,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  size: number,
  font: (fontSize: number) => string,
  minSize = 12,
): number {
  let fontSize = size;
  context.font = font(fontSize);
  while (fontSize > minSize && context.measureText(text).width > maxWidth) {
    fontSize -= 2;
    context.font = font(fontSize);
  }
  let shown = text;
  if (context.measureText(shown).width > maxWidth) {
    while (shown.length > 1 && context.measureText(`${shown}…`).width > maxWidth) shown = shown.slice(0, -1);
    shown = `${shown}…`;
  }
  context.fillText(shown, x, y);
  return fontSize;
}

/** Cover-fit an image into a box (like CSS object-fit: cover). */
export function drawCover(context: CanvasContext, image: Image, x: number, y: number, width: number, height: number): void {
  const scale = Math.max(width / image.width, height / image.height);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  context.drawImage(image, (image.width - sourceWidth) / 2, (image.height - sourceHeight) / 2, sourceWidth, sourceHeight, x, y, width, height);
}

export function drawContain(context: CanvasContext, image: Image, x: number, y: number, width: number, height: number): void {
  const scale = Math.min(width / image.width, height / image.height);
  const drawWidth = image.width * scale;
  const drawHeight = image.height * scale;
  context.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
}

export async function tryLoadImage(source: Buffer | string | null | undefined): Promise<Image | null> {
  if (!source) return null;
  try {
    if (typeof source === 'string') {
      const url = new URL(source);
      if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) return null;
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return null;
      return await loadImage(Buffer.from(await response.arrayBuffer()));
    }
    return await loadImage(source);
  } catch {
    return null;
  }
}

/** Initials placeholder when no image exists. */
export function drawInitials(context: CanvasContext, text: string, centerX: number, centerY: number, size: number, color: string = BRAND.white): void {
  const initials = text
    .split(/\s+/)
    .map((word) => word[0] ?? '')
    .join('')
    .slice(0, 3)
    .toUpperCase();
  context.fillStyle = color;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = display(size, 900);
  context.fillText(initials || '?', centerX, centerY);
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
}

export function hexToRgba(hex: string, alpha: number): string {
  const digits = hex.replace('#', '');
  const value = parseInt(digits.length === 3 ? digits.split('').map((digit) => digit + digit).join('') : digits, 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}
