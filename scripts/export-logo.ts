/** Exports the Clutchify logo and a banner as PNG into ./assets (used for the app icon / store pages). */
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
import { linearGradient } from '../src/cards/draw.js';
import { ensureFonts } from '../src/cards/fonts.js';
import { drawLogoFull, drawLogoMark } from '../src/cards/logo.js';
import { BRAND } from '../src/cards/theme.js';
import { body, display } from '../src/cards/draw.js';

ensureFonts();
const icon = createCanvas(1024, 1024);
const ic = icon.getContext('2d');
ic.fillStyle = BRAND.black;
ic.fillRect(0, 0, 1024, 1024);
drawLogoMark(ic, 512, 512, 760);
writeFileSync('assets/logo.png', icon.toBuffer('image/png'));

const banner = createCanvas(1920, 640);
const bc = banner.getContext('2d');
bc.fillStyle = linearGradient(bc, 0, 0, 1920, 640, ['#1b0f33', BRAND.black, '#120a24']);
bc.fillRect(0, 0, 1920, 640);
const halo = bc.createRadialGradient(960, 320, 20, 960, 320, 700);
halo.addColorStop(0, 'rgba(168,85,247,0.35)');
halo.addColorStop(1, 'rgba(0,0,0,0)');
bc.fillStyle = halo;
bc.fillRect(0, 0, 1920, 640);
bc.font = display(170 * 0.48, 900);
const w = 170 * 1.15 + bc.measureText('CLUTCHIFY').width;
drawLogoFull(bc, (1920 - w) / 2, 290, 170);
bc.fillStyle = BRAND.silver;
bc.font = body(48, 700);
bc.textAlign = 'center';
bc.fillText(BRAND.slogan.toUpperCase(), 960, 470);
writeFileSync('assets/banner.png', banner.toBuffer('image/png'));
console.log('assets/logo.png and assets/banner.png written');
