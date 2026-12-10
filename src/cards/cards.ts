import { createCanvas, type Image } from '@napi-rs/canvas';
import { achievement, type AchievementDef } from '../services/achievementCatalog.js';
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
  type Ctx,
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

function drawPattern(ctx: Ctx, t: CardTemplate, w: number, h: number): void {
  ctx.save();
  ctx.strokeStyle = t.patternColor;
  ctx.fillStyle = t.patternColor;
  ctx.lineWidth = 2;
  switch (t.pattern) {
    case 'grid':
      for (let x = 0; x < w; x += 36) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 36) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      break;
    case 'lines':
      ctx.lineWidth = 3;
      for (let x = -h; x < w; x += 28) {
        ctx.beginPath();
        ctx.moveTo(x, h);
        ctx.lineTo(x + h, 0);
        ctx.stroke();
      }
      break;
    case 'hex': {
      const r = 34;
      for (let row = 0, y = 0; y < h + r; row++, y += r * 1.5) {
        for (let x = row % 2 ? r * 0.87 : 0; x < w + r; x += r * 1.74) {
          hexPath(ctx, x, y, r - 3);
          ctx.stroke();
        }
      }
      break;
    }
    case 'rays': {
      const cx = w / 2;
      const cy = h * 0.36;
      for (let i = 0; i < 36; i += 2) {
        const a1 = (Math.PI * 2 * i) / 36;
        const a2 = (Math.PI * 2 * (i + 1)) / 36;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a1) * w * 1.5, cy + Math.sin(a1) * w * 1.5);
        ctx.lineTo(cx + Math.cos(a2) * w * 1.5, cy + Math.sin(a2) * w * 1.5);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'holo': {
      const colors = ['rgba(34,211,238,0.10)', 'rgba(168,85,247,0.10)', 'rgba(236,72,153,0.10)', 'rgba(250,204,21,0.07)'];
      for (let i = 0; i < 14; i++) {
        ctx.fillStyle = colors[i % colors.length]!;
        ctx.beginPath();
        const x = -w + (i * w) / 5;
        ctx.moveTo(x, h);
        ctx.lineTo(x + 70, h);
        ctx.lineTo(x + 70 + h * 0.8, 0);
        ctx.lineTo(x + h * 0.8, 0);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
  }
  ctx.restore();
}

/** Deterministic sparkles (no randomness: the same card always renders identically). */
function drawParticles(ctx: Ctx, t: CardTemplate, w: number, h: number, seed: string): void {
  let s = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  ctx.save();
  for (let i = 0; i < 60; i++) {
    const x = rnd() * w;
    const y = rnd() * h * 0.7;
    const r = 1 + rnd() * 2.6;
    ctx.fillStyle = hexToRgba(t.accent.startsWith('#') ? t.accent : '#ffffff', 0.25 + rnd() * 0.6);
    glow(ctx, t.glow, 8);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawFrame(ctx: Ctx, t: CardTemplate, w: number, h: number, chamfer: number): void {
  const fw = t.frameWidth;
  ctx.save();
  glow(ctx, t.glow, 14);
  chamferRect(ctx, fw / 2, fw / 2, w - fw, h - fw, chamfer);
  ctx.lineWidth = fw;
  ctx.strokeStyle = linearGradient(ctx, 0, 0, w, h, t.frame);
  ctx.stroke();
  noGlow(ctx);
  chamferRect(ctx, fw + 8, fw + 8, w - 2 * fw - 16, h - 2 * fw - 16, chamfer - 6);
  ctx.lineWidth = 2;
  ctx.strokeStyle = hexToRgba('#ffffff', 0.18);
  ctx.stroke();
  ctx.restore();
}

function statCell(ctx: Ctx, t: CardTemplate, x: number, y: number, w: number, h: number, value: string, label: string): void {
  ctx.fillStyle = t.statPanel;
  chamferRect(ctx, x, y, w, h, 12);
  ctx.fill();
  ctx.strokeStyle = hexToRgba('#ffffff', 0.08);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = t.text;
  fitText(ctx, value, x + w / 2, y + h * 0.56, w - 16, 44, (s) => display(s, 800));
  ctx.fillStyle = t.textMuted;
  ctx.font = body(20, 700);
  ctx.fillText(label, x + w / 2, y + h - 16);
  ctx.textAlign = 'left';
}

function flagPlate(ctx: Ctx, code: string, x: number, y: number, t: CardTemplate): void {
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  roundRect(ctx, x, y, 78, 42, 8);
  ctx.fill();
  ctx.strokeStyle = t.accent;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = t.text;
  ctx.font = display(22, 800);
  ctx.textAlign = 'center';
  ctx.fillText(code, x + 39, y + 30);
  ctx.textAlign = 'left';
}

function awardStrip(ctx: Ctx, awards: { code: string; count: number }[], x: number, y: number, maxW: number, r: number, t: CardTemplate): void {
  const defs = awards
    .map((a) => ({ def: achievement(a.code), count: a.count }))
    .sort((a, b) => order(a.def) - order(b.def))
    .slice(0, Math.floor(maxW / (r * 2.3)));
  let cx = x + r;
  for (const { def, count } of defs) {
    drawBadge(ctx, def, cx, y, r);
    if (count > 1) {
      ctx.fillStyle = t.text;
      ctx.font = display(16, 900);
      ctx.textAlign = 'center';
      ctx.fillText(`×${count}`, cx, y + r + 22);
      ctx.textAlign = 'left';
    }
    cx += r * 2.3;
  }
}

const AWARD_PRIORITY = ['CHAMPION', 'UNDEFEATED', 'TOURNAMENT_MVP', 'FINALIST', 'BEST_PLAYER', 'BEST_CAPTAIN', 'MVP', 'FEAT', 'WIN_STREAK_10', 'WIN_STREAK_5', 'WIN_STREAK_3', 'FIRST_WIN', 'EVENT_PARTICIPANT'];
const order = (d: AchievementDef) => {
  const i = AWARD_PRIORITY.indexOf(d.code);
  return i === -1 ? 99 : i;
};

export async function renderPlayerCard(data: PlayerCardData, templateId: string): Promise<Buffer> {
  ensureFonts();
  const t = getTemplate(templateId);
  const W = 900;
  const H = 1260;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // Background.
  chamferRect(ctx, 0, 0, W, H, 60);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = linearGradient(ctx, 0, 0, 0, H, t.background);
  ctx.fillRect(0, 0, W, H);
  drawPattern(ctx, t, W, H);
  const halo = ctx.createRadialGradient(W / 2, 470, 40, W / 2, 470, 520);
  halo.addColorStop(0, data.teamColor ? hexToRgba(data.teamColor, 0.45) : t.glow);
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, H);
  if (t.particles) drawParticles(ctx, t, W, H, data.name);
  // Subtle brand watermark behind the photo.
  ctx.globalAlpha = 0.07;
  drawLogoMark(ctx, W / 2, 470, 700, { glow: false });
  ctx.globalAlpha = 1;
  ctx.restore();

  // Photo.
  const pcx = W / 2;
  const pcy = 450;
  const pr = 250;
  ctx.save();
  glow(ctx, t.glow, 60);
  hexPath(ctx, pcx, pcy, pr + 14);
  ctx.fillStyle = linearGradient(ctx, pcx - pr, pcy - pr, pcx + pr, pcy + pr, t.frame);
  ctx.fill();
  noGlow(ctx);
  hexPath(ctx, pcx, pcy, pr);
  ctx.clip();
  ctx.fillStyle = linearGradient(ctx, 0, pcy - pr, 0, pcy + pr, ['#2a2140', '#0b0a10']);
  ctx.fillRect(pcx - pr, pcy - pr, pr * 2, pr * 2);
  if (data.photo) drawCover(ctx, data.photo, pcx - pr, pcy - pr, pr * 2, pr * 2);
  else drawInitials(ctx, data.name, pcx, pcy, 150, t.text);
  const fade = ctx.createLinearGradient(0, pcy + pr * 0.35, 0, pcy + pr);
  fade.addColorStop(0, 'rgba(7,6,11,0)');
  fade.addColorStop(1, 'rgba(7,6,11,0.75)');
  ctx.fillStyle = fade;
  ctx.fillRect(pcx - pr, pcy - pr, pr * 2, pr * 2);
  ctx.restore();

  // Rating + position (top-left).
  ctx.textAlign = 'center';
  if (data.rating !== null) {
    ctx.fillStyle = t.text;
    glow(ctx, t.glow, 24);
    ctx.font = display(104, 900);
    ctx.fillText(String(data.rating), 140, 200);
    noGlow(ctx);
    ctx.fillStyle = t.textMuted;
    ctx.font = body(24, 700);
    ctx.fillText('NOTE', 140, 232);
  }
  if (data.position) {
    ctx.fillStyle = t.accent;
    fitText(ctx, data.position.toUpperCase(), 140, data.rating !== null ? 282 : 200, 180, 32, (s) => display(s, 800));
  }
  if (data.number !== null) {
    ctx.fillStyle = hexToRgba('#ffffff', 0.85);
    ctx.font = display(40, 900);
    ctx.fillText(`#${data.number}`, 140, data.rating !== null || data.position ? 340 : 200);
  }
  ctx.textAlign = 'left';

  // Team logo (top-right).
  if (data.teamLogo) {
    ctx.save();
    glow(ctx, t.glow, 20);
    drawContain(ctx, data.teamLogo, W - 230, 110, 140, 140);
    ctx.restore();
  } else if (data.teamTag || data.teamName) {
    ctx.fillStyle = t.statPanel;
    hexPath(ctx, W - 160, 180, 70);
    ctx.fill();
    ctx.strokeStyle = t.accent;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = t.text;
    ctx.textAlign = 'center';
    fitText(ctx, (data.teamTag ?? data.teamName ?? '').slice(0, 5), W - 160, 192, 110, 34, (s) => display(s, 900));
    ctx.textAlign = 'left';
  }
  if (data.nationality) flagPlate(ctx, data.nationality, W - 199, 268, t);

  // Ribbon.
  const ribbon = data.edition ?? t.ribbon;
  if (ribbon) {
    ctx.save();
    ctx.fillStyle = linearGradient(ctx, 0, 0, W, 0, t.frame);
    chamferRect(ctx, W / 2 - 170, 52, 340, 44, 14);
    ctx.fill();
    ctx.fillStyle = BRAND.black;
    ctx.textAlign = 'center';
    fitText(ctx, ribbon.toUpperCase(), W / 2, 84, 310, 22, (s) => display(s, 900));
    ctx.restore();
  }

  // Name plate.
  ctx.textAlign = 'center';
  ctx.fillStyle = t.text;
  glow(ctx, t.glow, 26);
  fitText(ctx, data.name.toUpperCase(), W / 2, 790, W - 140, 74, (s) => display(s, 900), 28);
  noGlow(ctx);
  const sub = [data.teamName, data.game].filter(Boolean).join('  •  ');
  if (sub) {
    ctx.fillStyle = t.textMuted;
    fitText(ctx, sub.toUpperCase(), W / 2, 836, W - 160, 30, (s) => body(s, 700));
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = linearGradient(ctx, 120, 0, W - 120, 0, ['rgba(0,0,0,0)', t.accent, 'rgba(0,0,0,0)']);
  ctx.fillRect(120, 860, W - 240, 3);

  // Stats grid 3x2.
  const s = data.stats;
  const cells: [string, string][] = [
    [String(s.played), 'MATCHS'],
    [String(s.wins), 'VICTOIRES'],
    [s.winRate === null ? '—' : `${Math.round(s.winRate)}%`, 'WIN RATE'],
    [String(s.titles), 'TITRES'],
    [String(s.mvps), 'MVP'],
    [String(s.tournaments), 'TOURNOIS'],
  ];
  const gx = 80;
  const gy = 885;
  const cw = (W - 160 - 2 * 18) / 3;
  const ch = 108;
  cells.forEach(([v, l], i) => statCell(ctx, t, gx + (i % 3) * (cw + 18), gy + Math.floor(i / 3) * (ch + 14), cw, ch, v, l));

  // Awards + footer.
  if (data.awards.length) awardStrip(ctx, data.awards, 90, 1158, W - 420, 24, t);
  ctx.save();
  ctx.globalAlpha = 0.9;
  drawLogoFull(ctx, W - 330, 1170, 40, t.text);
  ctx.restore();

  drawFrame(ctx, t, W, H, 60);
  return canvas.toBuffer('image/png');
}

export async function renderTeamCard(data: TeamCardData, templateId: string): Promise<Buffer> {
  ensureFonts();
  const t = getTemplate(templateId);
  const W = 1500;
  const H = 860;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const primary = data.primaryColor ?? t.accent;

  chamferRect(ctx, 0, 0, W, H, 50);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = linearGradient(ctx, 0, 0, W, H, t.background);
  ctx.fillRect(0, 0, W, H);
  if (data.banner) {
    ctx.globalAlpha = 0.45;
    drawCover(ctx, data.banner, 0, 0, W, H);
    ctx.globalAlpha = 1;
  }
  drawPattern(ctx, t, W, H);
  const shade = ctx.createLinearGradient(0, 0, W, 0);
  shade.addColorStop(0, 'rgba(7,6,11,0.35)');
  shade.addColorStop(0.45, 'rgba(7,6,11,0.8)');
  shade.addColorStop(1, 'rgba(7,6,11,0.92)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);
  const halo = ctx.createRadialGradient(300, 380, 30, 300, 380, 420);
  halo.addColorStop(0, hexToRgba(primary.startsWith('#') ? primary : '#a855f7', 0.5));
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, H);
  if (t.particles) drawParticles(ctx, t, W, H, data.name);
  ctx.restore();

  // Logo.
  ctx.save();
  glow(ctx, hexToRgba(primary, 0.8), 50);
  hexPath(ctx, 300, 370, 215);
  ctx.fillStyle = linearGradient(ctx, 100, 170, 500, 570, data.secondaryColor ? [primary, data.secondaryColor] : [...t.frame]);
  ctx.fill();
  noGlow(ctx);
  hexPath(ctx, 300, 370, 200);
  ctx.fillStyle = '#0b0a10';
  ctx.fill();
  if (data.logo) {
    hexPath(ctx, 300, 370, 196);
    ctx.clip();
    drawContain(ctx, data.logo, 145, 215, 310, 310);
  } else {
    if (data.tag) {
      ctx.fillStyle = t.text;
      ctx.textAlign = 'center';
      fitText(ctx, data.tag, 300, 405, 300, 110, (s) => display(s, 900));
      ctx.textAlign = 'left';
    } else drawInitials(ctx, data.name, 300, 370, 110, t.text);
  }
  ctx.restore();

  // Rank badge under logo.
  ctx.textAlign = 'center';
  if (data.rank) {
    ctx.fillStyle = linearGradient(ctx, 160, 0, 440, 0, t.frame);
    chamferRect(ctx, 170, 615, 260, 70, 16);
    ctx.fill();
    ctx.fillStyle = BRAND.black;
    ctx.font = display(38, 900);
    ctx.fillText(`#${data.rank.rank}`, 300, 663);
    ctx.fillStyle = t.textMuted;
    ctx.font = body(22, 700);
    ctx.fillText(`CLASSEMENT · ${data.rank.of} ÉQUIPES`, 300, 718);
  } else {
    ctx.fillStyle = t.textMuted;
    ctx.font = body(22, 700);
    ctx.fillText('NON CLASSÉE', 300, 663);
  }
  ctx.textAlign = 'left';

  // Identity.
  const x0 = 580;
  ctx.fillStyle = t.accent;
  ctx.font = body(28, 700);
  ctx.fillText(`${data.game.toUpperCase()}${data.tag ? `  •  [${data.tag}]` : ''}`, x0, 130);
  ctx.fillStyle = t.text;
  glow(ctx, t.glow, 24);
  fitText(ctx, data.name.toUpperCase(), x0, 210, W - x0 - 80, 80, (s) => display(s, 900), 30);
  noGlow(ctx);
  ctx.fillStyle = t.textMuted;
  ctx.font = body(26, 600);
  ctx.fillText(`Capitaine : ${data.captain ?? '—'}   ·   Fondée le ${data.createdAt.toLocaleDateString('fr-FR')}`, x0, 256);

  // Stats row.
  const st = data.stats;
  const cells: [string, string][] = [
    [String(st.played), 'MATCHS'],
    [`${st.wins}-${st.losses}`, 'V - D'],
    [st.winRate === null ? '—' : `${Math.round(st.winRate)}%`, 'WIN RATE'],
    [String(st.tournaments), 'TOURNOIS'],
    [String(st.titles), 'TITRES'],
  ];
  const cw = (W - x0 - 80 - 4 * 14) / 5;
  cells.forEach(([v, l], i) => statCell(ctx, t, x0 + i * (cw + 14), 290, cw, 112, v, l));

  // Roster.
  ctx.fillStyle = t.text;
  ctx.font = display(24, 800);
  ctx.fillText('EFFECTIF', x0, 456);
  const roster = data.roster.slice(0, 10);
  roster.forEach((r, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const rx = x0 + col * ((W - x0 - 80) / 2);
    const ry = 476 + row * 50;
    ctx.fillStyle = t.statPanel;
    chamferRect(ctx, rx, ry, (W - x0 - 80) / 2 - 14, 42, 10);
    ctx.fill();
    ctx.fillStyle = t.text;
    fitText(ctx, r.name, rx + 14, ry + 29, 260, 24, (s) => body(s, 700));
    ctx.fillStyle = t.accent;
    ctx.textAlign = 'right';
    ctx.font = body(20, 700);
    ctx.fillText(r.role.toUpperCase(), rx + (W - x0 - 80) / 2 - 28, ry + 28);
    ctx.textAlign = 'left';
  });
  if (data.roster.length > roster.length) {
    ctx.fillStyle = t.textMuted;
    ctx.font = body(20, 600);
    ctx.fillText(`+ ${data.roster.length - roster.length} autre(s)`, x0, 476 + 5 * 50 + 20);
  }

  // Titles won (by tournament name), between the roster and the footer.
  if (data.titles?.length) {
    ctx.save();
    ctx.fillStyle = '#facc15';
    glow(ctx, 'rgba(250,204,21,0.55)', 12);
    const more = data.titles.length > 4 ? `  +${data.titles.length - 4}` : '';
    fitText(ctx, `TITRES : ${data.titles.slice(0, 4).join('  ·  ').toUpperCase()}${more}`, x0, 762, W - x0 - 80, 24, (s) => display(s, 800));
    ctx.restore();
  }

  // Awards + footer.
  if (data.awards.length) awardStrip(ctx, data.awards, 90, 790, 420, 24, t);
  drawLogoFull(ctx, W - 380, 790, 44, t.text);
  drawFrame(ctx, t, W, H, 50);
  return canvas.toBuffer('image/png');
}
