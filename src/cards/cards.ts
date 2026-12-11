import { createCanvas, type Image } from '@napi-rs/canvas';
import { achievement, type AchievementDefinition } from '../services/achievementCatalog.js';
import { drawBadge } from './badges.js';
import {
  body,
  chamferRect,
  display,
  drawContain,
  drawCover,
  drawInitials,
  fitText,
  glow,
  hexPath,
  hexToRgba,
  linearGradient,
  noGlow,
  roundRect,
  type CanvasContext,
} from './draw.js';
import { ensureFonts } from './fonts.js';
import { drawLogoFull, drawLogoMark } from './logo.js';
import { getTemplate, type CardTemplate } from './templates.js';
import { BRAND } from './theme.js';

/** Card data: only real values. A stat set to `null` is shown as "—", never invented. */
export interface PlayerCardData {
  name: string;
  photo: Image | null;
  teamName: string | null;
  teamTag: string | null;
  teamLogo: Image | null;
  teamColor: string | null;
  game: string | null;
  position: string | null;
  nationality: string | null;
  number: number | null;
  rating: number | null;
  stats: { played: number; wins: number; winRate: number | null; titles: number; mvps: number; tournaments: number };
  awards: { code: string; count: number }[];
  edition?: string | null;
}

export interface TeamCardData {
  name: string;
  tag: string | null;
  game: string;
  logo: Image | null;
  banner: Image | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  captain: string | null;
  roster: { name: string; role: string }[];
  rank: { rank: number; of: number } | null;
  stats: { played: number; wins: number; losses: number; winRate: number | null; titles: number; tournaments: number };
  awards: { code: string; count: number }[];
  /** Names of tournaments won, most recent first. */
  titles?: string[];
  createdAt: Date;
}

function drawPattern(context: CanvasContext, template: CardTemplate, width: number, height: number): void {
  context.save();
  context.strokeStyle = template.patternColor;
  context.fillStyle = template.patternColor;
  context.lineWidth = 2;
  switch (template.pattern) {
    case 'grid':
      for (let x = 0; x < width; x += 36) {
        context.beginPath();
        context.moveTo(x, 0);
        context.lineTo(x, height);
        context.stroke();
      }
      for (let y = 0; y < height; y += 36) {
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(width, y);
        context.stroke();
      }
      break;
    case 'lines':
      context.lineWidth = 3;
      for (let x = -height; x < width; x += 28) {
        context.beginPath();
        context.moveTo(x, height);
        context.lineTo(x + height, 0);
        context.stroke();
      }
      break;
    case 'hex': {
      const radius = 34;
      for (let row = 0, y = 0; y < height + radius; row++, y += radius * 1.5) {
        for (let x = row % 2 ? radius * 0.87 : 0; x < width + radius; x += radius * 1.74) {
          hexPath(context, x, y, radius - 3);
          context.stroke();
        }
      }
      break;
    }
    case 'rays': {
      const centerX = width / 2;
      const centerY = height * 0.36;
      for (let ray = 0; ray < 36; ray += 2) {
        const startAngle = (Math.PI * 2 * ray) / 36;
        const endAngle = (Math.PI * 2 * (ray + 1)) / 36;
        context.beginPath();
        context.moveTo(centerX, centerY);
        context.lineTo(centerX + Math.cos(startAngle) * width * 1.5, centerY + Math.sin(startAngle) * width * 1.5);
        context.lineTo(centerX + Math.cos(endAngle) * width * 1.5, centerY + Math.sin(endAngle) * width * 1.5);
        context.closePath();
        context.fill();
      }
      break;
    }
    case 'holo': {
      const colors = ['rgba(34,211,238,0.10)', 'rgba(168,85,247,0.10)', 'rgba(236,72,153,0.10)', 'rgba(250,204,21,0.07)'];
      for (let stripe = 0; stripe < 14; stripe++) {
        context.fillStyle = colors[stripe % colors.length]!;
        context.beginPath();
        const x = -width + (stripe * width) / 5;
        context.moveTo(x, height);
        context.lineTo(x + 70, height);
        context.lineTo(x + 70 + height * 0.8, 0);
        context.lineTo(x + height * 0.8, 0);
        context.closePath();
        context.fill();
      }
      break;
    }
  }
  context.restore();
}

/** Deterministic sparkles (no randomness: the same card always renders identically). */
function drawParticles(context: CanvasContext, template: CardTemplate, width: number, height: number, seed: string): void {
  let state = [...seed].reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 7);
  const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  context.save();
  for (let particle = 0; particle < 60; particle++) {
    const x = random() * width;
    const y = random() * height * 0.7;
    const radius = 1 + random() * 2.6;
    context.fillStyle = hexToRgba(template.accent.startsWith('#') ? template.accent : '#ffffff', 0.25 + random() * 0.6);
    glow(context, template.glow, 8);
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

function drawFrame(context: CanvasContext, template: CardTemplate, width: number, height: number, chamfer: number): void {
  const frameWidth = template.frameWidth;
  context.save();
  glow(context, template.glow, 14);
  chamferRect(context, frameWidth / 2, frameWidth / 2, width - frameWidth, height - frameWidth, chamfer);
  context.lineWidth = frameWidth;
  context.strokeStyle = linearGradient(context, 0, 0, width, height, template.frame);
  context.stroke();
  noGlow(context);
  chamferRect(context, frameWidth + 8, frameWidth + 8, width - 2 * frameWidth - 16, height - 2 * frameWidth - 16, chamfer - 6);
  context.lineWidth = 2;
  context.strokeStyle = hexToRgba('#ffffff', 0.18);
  context.stroke();
  context.restore();
}

function statCell(context: CanvasContext, template: CardTemplate, x: number, y: number, width: number, height: number, value: string, label: string): void {
  context.fillStyle = template.statPanel;
  chamferRect(context, x, y, width, height, 12);
  context.fill();
  context.strokeStyle = hexToRgba('#ffffff', 0.08);
  context.lineWidth = 1.5;
  context.stroke();
  context.textAlign = 'center';
  context.fillStyle = template.text;
  fitText(context, value, x + width / 2, y + height * 0.56, width - 16, 44, (fontSize) => display(fontSize, 800));
  context.fillStyle = template.textMuted;
  context.font = body(20, 700);
  context.fillText(label, x + width / 2, y + height - 16);
  context.textAlign = 'left';
}

function flagPlate(context: CanvasContext, code: string, x: number, y: number, template: CardTemplate): void {
  context.fillStyle = 'rgba(0,0,0,0.45)';
  roundRect(context, x, y, 78, 42, 8);
  context.fill();
  context.strokeStyle = template.accent;
  context.lineWidth = 2;
  context.stroke();
  context.fillStyle = template.text;
  context.font = display(22, 800);
  context.textAlign = 'center';
  context.fillText(code, x + 39, y + 30);
  context.textAlign = 'left';
}

function awardStrip(context: CanvasContext, awards: { code: string; count: number }[], x: number, y: number, maxWidth: number, radius: number, template: CardTemplate): void {
  const badges = awards
    .map((award) => ({ definition: achievement(award.code), count: award.count }))
    .sort((first, second) => order(first.definition) - order(second.definition))
    .slice(0, Math.floor(maxWidth / (radius * 2.3)));
  let centerX = x + radius;
  for (const { definition, count } of badges) {
    drawBadge(context, definition, centerX, y, radius);
    if (count > 1) {
      context.fillStyle = template.text;
      context.font = display(16, 900);
      context.textAlign = 'center';
      context.fillText(`×${count}`, centerX, y + radius + 22);
      context.textAlign = 'left';
    }
    centerX += radius * 2.3;
  }
}

const AWARD_PRIORITY = ['CHAMPION', 'UNDEFEATED', 'TOURNAMENT_MVP', 'FINALIST', 'BEST_PLAYER', 'BEST_CAPTAIN', 'MVP', 'FEAT', 'WIN_STREAK_10', 'WIN_STREAK_5', 'WIN_STREAK_3', 'FIRST_WIN', 'EVENT_PARTICIPANT'];
const order = (definition: AchievementDefinition) => {
  const index = AWARD_PRIORITY.indexOf(definition.code);
  return index === -1 ? 99 : index;
};

export async function renderPlayerCard(data: PlayerCardData, templateId: string): Promise<Buffer> {
  ensureFonts();
  const template = getTemplate(templateId);
  const cardWidth = 900;
  const cardHeight = 1260;
  const canvas = createCanvas(cardWidth, cardHeight);
  const context = canvas.getContext('2d');

  // Background.
  chamferRect(context, 0, 0, cardWidth, cardHeight, 60);
  context.save();
  context.clip();
  context.fillStyle = linearGradient(context, 0, 0, 0, cardHeight, template.background);
  context.fillRect(0, 0, cardWidth, cardHeight);
  drawPattern(context, template, cardWidth, cardHeight);
  const halo = context.createRadialGradient(cardWidth / 2, 470, 40, cardWidth / 2, 470, 520);
  halo.addColorStop(0, data.teamColor ? hexToRgba(data.teamColor, 0.45) : template.glow);
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  context.fillStyle = halo;
  context.fillRect(0, 0, cardWidth, cardHeight);
  if (template.particles) drawParticles(context, template, cardWidth, cardHeight, data.name);
  // Subtle brand watermark behind the photo.
  context.globalAlpha = 0.07;
  drawLogoMark(context, cardWidth / 2, 470, 700, { glow: false });
  context.globalAlpha = 1;
  context.restore();

  // Photo.
  const photoCenterX = cardWidth / 2;
  const photoCenterY = 450;
  const photoRadius = 250;
  context.save();
  glow(context, template.glow, 60);
  hexPath(context, photoCenterX, photoCenterY, photoRadius + 14);
  context.fillStyle = linearGradient(context, photoCenterX - photoRadius, photoCenterY - photoRadius, photoCenterX + photoRadius, photoCenterY + photoRadius, template.frame);
  context.fill();
  noGlow(context);
  hexPath(context, photoCenterX, photoCenterY, photoRadius);
  context.clip();
  context.fillStyle = linearGradient(context, 0, photoCenterY - photoRadius, 0, photoCenterY + photoRadius, ['#2a2140', '#0b0a10']);
  context.fillRect(photoCenterX - photoRadius, photoCenterY - photoRadius, photoRadius * 2, photoRadius * 2);
  if (data.photo) drawCover(context, data.photo, photoCenterX - photoRadius, photoCenterY - photoRadius, photoRadius * 2, photoRadius * 2);
  else drawInitials(context, data.name, photoCenterX, photoCenterY, 150, template.text);
  const fade = context.createLinearGradient(0, photoCenterY + photoRadius * 0.35, 0, photoCenterY + photoRadius);
  fade.addColorStop(0, 'rgba(7,6,11,0)');
  fade.addColorStop(1, 'rgba(7,6,11,0.75)');
  context.fillStyle = fade;
  context.fillRect(photoCenterX - photoRadius, photoCenterY - photoRadius, photoRadius * 2, photoRadius * 2);
  context.restore();

  // Rating + position (top-left).
  context.textAlign = 'center';
  if (data.rating !== null) {
    context.fillStyle = template.text;
    glow(context, template.glow, 24);
    context.font = display(104, 900);
    context.fillText(String(data.rating), 140, 200);
    noGlow(context);
    context.fillStyle = template.textMuted;
    context.font = body(24, 700);
    context.fillText('NOTE', 140, 232);
  }
  if (data.position) {
    context.fillStyle = template.accent;
    fitText(context, data.position.toUpperCase(), 140, data.rating !== null ? 282 : 200, 180, 32, (fontSize) => display(fontSize, 800));
  }
  if (data.number !== null) {
    context.fillStyle = hexToRgba('#ffffff', 0.85);
    context.font = display(40, 900);
    context.fillText(`#${data.number}`, 140, data.rating !== null || data.position ? 340 : 200);
  }
  context.textAlign = 'left';

  // Team logo (top-right).
  if (data.teamLogo) {
    context.save();
    glow(context, template.glow, 20);
    drawContain(context, data.teamLogo, cardWidth - 230, 110, 140, 140);
    context.restore();
  } else if (data.teamTag || data.teamName) {
    context.fillStyle = template.statPanel;
    hexPath(context, cardWidth - 160, 180, 70);
    context.fill();
    context.strokeStyle = template.accent;
    context.lineWidth = 3;
    context.stroke();
    context.fillStyle = template.text;
    context.textAlign = 'center';
    fitText(context, (data.teamTag ?? data.teamName ?? '').slice(0, 5), cardWidth - 160, 192, 110, 34, (fontSize) => display(fontSize, 900));
    context.textAlign = 'left';
  }
  if (data.nationality) flagPlate(context, data.nationality, cardWidth - 199, 268, template);

  // Ribbon.
  const ribbon = data.edition ?? template.ribbon;
  if (ribbon) {
    context.save();
    context.fillStyle = linearGradient(context, 0, 0, cardWidth, 0, template.frame);
    chamferRect(context, cardWidth / 2 - 170, 52, 340, 44, 14);
    context.fill();
    context.fillStyle = BRAND.black;
    context.textAlign = 'center';
    fitText(context, ribbon.toUpperCase(), cardWidth / 2, 84, 310, 22, (fontSize) => display(fontSize, 900));
    context.restore();
  }

  // Name plate.
  context.textAlign = 'center';
  context.fillStyle = template.text;
  glow(context, template.glow, 26);
  fitText(context, data.name.toUpperCase(), cardWidth / 2, 790, cardWidth - 140, 74, (fontSize) => display(fontSize, 900), 28);
  noGlow(context);
  const subtitle = [data.teamName, data.game].filter(Boolean).join('  •  ');
  if (subtitle) {
    context.fillStyle = template.textMuted;
    fitText(context, subtitle.toUpperCase(), cardWidth / 2, 836, cardWidth - 160, 30, (fontSize) => body(fontSize, 700));
  }
  context.textAlign = 'left';
  context.fillStyle = linearGradient(context, 120, 0, cardWidth - 120, 0, ['rgba(0,0,0,0)', template.accent, 'rgba(0,0,0,0)']);
  context.fillRect(120, 860, cardWidth - 240, 3);

  // Stats grid 3x2.
  const stats = data.stats;
  const cells: [string, string][] = [
    [String(stats.played), 'MATCHS'],
    [String(stats.wins), 'VICTOIRES'],
    [stats.winRate === null ? '—' : `${Math.round(stats.winRate)}%`, 'WIN RATE'],
    [String(stats.titles), 'TITRES'],
    [String(stats.mvps), 'MVP'],
    [String(stats.tournaments), 'TOURNOIS'],
  ];
  const gridX = 80;
  const gridY = 885;
  const cellWidth = (cardWidth - 160 - 2 * 18) / 3;
  const cellHeight = 108;
  cells.forEach(([value, label], index) => statCell(context, template, gridX + (index % 3) * (cellWidth + 18), gridY + Math.floor(index / 3) * (cellHeight + 14), cellWidth, cellHeight, value, label));

  // Awards + footer.
  if (data.awards.length) awardStrip(context, data.awards, 90, 1158, cardWidth - 420, 24, template);
  context.save();
  context.globalAlpha = 0.9;
  drawLogoFull(context, cardWidth - 330, 1170, 40, template.text);
  context.restore();

  drawFrame(context, template, cardWidth, cardHeight, 60);
  return canvas.toBuffer('image/png');
}

export async function renderTeamCard(data: TeamCardData, templateId: string): Promise<Buffer> {
  ensureFonts();
  const template = getTemplate(templateId);
  const cardWidth = 1500;
  const cardHeight = 860;
  const canvas = createCanvas(cardWidth, cardHeight);
  const context = canvas.getContext('2d');
  const primary = data.primaryColor ?? template.accent;

  chamferRect(context, 0, 0, cardWidth, cardHeight, 50);
  context.save();
  context.clip();
  context.fillStyle = linearGradient(context, 0, 0, cardWidth, cardHeight, template.background);
  context.fillRect(0, 0, cardWidth, cardHeight);
  if (data.banner) {
    context.globalAlpha = 0.45;
    drawCover(context, data.banner, 0, 0, cardWidth, cardHeight);
    context.globalAlpha = 1;
  }
  drawPattern(context, template, cardWidth, cardHeight);
  const shade = context.createLinearGradient(0, 0, cardWidth, 0);
  shade.addColorStop(0, 'rgba(7,6,11,0.35)');
  shade.addColorStop(0.45, 'rgba(7,6,11,0.8)');
  shade.addColorStop(1, 'rgba(7,6,11,0.92)');
  context.fillStyle = shade;
  context.fillRect(0, 0, cardWidth, cardHeight);
  const halo = context.createRadialGradient(300, 380, 30, 300, 380, 420);
  halo.addColorStop(0, hexToRgba(primary.startsWith('#') ? primary : '#a855f7', 0.5));
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  context.fillStyle = halo;
  context.fillRect(0, 0, cardWidth, cardHeight);
  if (template.particles) drawParticles(context, template, cardWidth, cardHeight, data.name);
  context.restore();

  // Logo.
  context.save();
  glow(context, hexToRgba(primary, 0.8), 50);
  hexPath(context, 300, 370, 215);
  context.fillStyle = linearGradient(context, 100, 170, 500, 570, data.secondaryColor ? [primary, data.secondaryColor] : [...template.frame]);
  context.fill();
  noGlow(context);
  hexPath(context, 300, 370, 200);
  context.fillStyle = '#0b0a10';
  context.fill();
  if (data.logo) {
    hexPath(context, 300, 370, 196);
    context.clip();
    drawContain(context, data.logo, 145, 215, 310, 310);
  } else {
    if (data.tag) {
      context.fillStyle = template.text;
      context.textAlign = 'center';
      fitText(context, data.tag, 300, 405, 300, 110, (fontSize) => display(fontSize, 900));
      context.textAlign = 'left';
    } else drawInitials(context, data.name, 300, 370, 110, template.text);
  }
  context.restore();

  // Rank badge under logo.
  context.textAlign = 'center';
  if (data.rank) {
    context.fillStyle = linearGradient(context, 160, 0, 440, 0, template.frame);
    chamferRect(context, 170, 615, 260, 70, 16);
    context.fill();
    context.fillStyle = BRAND.black;
    context.font = display(38, 900);
    context.fillText(`#${data.rank.rank}`, 300, 663);
    context.fillStyle = template.textMuted;
    context.font = body(22, 700);
    context.fillText(`CLASSEMENT · ${data.rank.of} ÉQUIPES`, 300, 718);
  } else {
    context.fillStyle = template.textMuted;
    context.font = body(22, 700);
    context.fillText('NON CLASSÉE', 300, 663);
  }
  context.textAlign = 'left';

  // Identity.
  const contentX = 580;
  context.fillStyle = template.accent;
  context.font = body(28, 700);
  context.fillText(`${data.game.toUpperCase()}${data.tag ? `  •  [${data.tag}]` : ''}`, contentX, 130);
  context.fillStyle = template.text;
  glow(context, template.glow, 24);
  fitText(context, data.name.toUpperCase(), contentX, 210, cardWidth - contentX - 80, 80, (fontSize) => display(fontSize, 900), 30);
  noGlow(context);
  context.fillStyle = template.textMuted;
  context.font = body(26, 600);
  context.fillText(`Capitaine : ${data.captain ?? '—'}   ·   Fondée le ${data.createdAt.toLocaleDateString('fr-FR')}`, contentX, 256);

  // Stats row.
  const stats = data.stats;
  const cells: [string, string][] = [
    [String(stats.played), 'MATCHS'],
    [`${stats.wins}-${stats.losses}`, 'V - D'],
    [stats.winRate === null ? '—' : `${Math.round(stats.winRate)}%`, 'WIN RATE'],
    [String(stats.tournaments), 'TOURNOIS'],
    [String(stats.titles), 'TITRES'],
  ];
  const cellWidth = (cardWidth - contentX - 80 - 4 * 14) / 5;
  cells.forEach(([value, label], index) => statCell(context, template, contentX + index * (cellWidth + 14), 290, cellWidth, 112, value, label));

  // Roster.
  context.fillStyle = template.text;
  context.font = display(24, 800);
  context.fillText('EFFECTIF', contentX, 456);
  const roster = data.roster.slice(0, 10);
  roster.forEach((member, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const cellX = contentX + column * ((cardWidth - contentX - 80) / 2);
    const cellY = 476 + row * 50;
    context.fillStyle = template.statPanel;
    chamferRect(context, cellX, cellY, (cardWidth - contentX - 80) / 2 - 14, 42, 10);
    context.fill();
    context.fillStyle = template.text;
    fitText(context, member.name, cellX + 14, cellY + 29, 260, 24, (fontSize) => body(fontSize, 700));
    context.fillStyle = template.accent;
    context.textAlign = 'right';
    context.font = body(20, 700);
    context.fillText(member.role.toUpperCase(), cellX + (cardWidth - contentX - 80) / 2 - 28, cellY + 28);
    context.textAlign = 'left';
  });
  if (data.roster.length > roster.length) {
    context.fillStyle = template.textMuted;
    context.font = body(20, 600);
    context.fillText(`+ ${data.roster.length - roster.length} autre(s)`, contentX, 476 + 5 * 50 + 20);
  }

  // Titles won (by tournament name), between the roster and the footer.
  if (data.titles?.length) {
    context.save();
    context.fillStyle = '#facc15';
    glow(context, 'rgba(250,204,21,0.55)', 12);
    const more = data.titles.length > 4 ? `  +${data.titles.length - 4}` : '';
    fitText(context, `TITRES : ${data.titles.slice(0, 4).join('  ·  ').toUpperCase()}${more}`, contentX, 762, cardWidth - contentX - 80, 24, (fontSize) => display(fontSize, 800));
    context.restore();
  }

  // Awards + footer.
  if (data.awards.length) awardStrip(context, data.awards, 90, 790, 420, 24, template);
  drawLogoFull(context, cardWidth - 380, 790, 44, template.text);
  drawFrame(context, template, cardWidth, cardHeight, 50);
  return canvas.toBuffer('image/png');
}
