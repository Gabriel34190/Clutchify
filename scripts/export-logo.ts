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
const iconContext = icon.getContext('2d');
iconContext.fillStyle = BRAND.black;
iconContext.fillRect(0, 0, 1024, 1024);
drawLogoMark(iconContext, 512, 512, 760);
writeFileSync('assets/logo.png', icon.toBuffer('image/png'));

const banner = createCanvas(1920, 640);
const bannerContext = banner.getContext('2d');
bannerContext.fillStyle = linearGradient(bannerContext, 0, 0, 1920, 640, ['#1b0f33', BRAND.black, '#120a24']);
bannerContext.fillRect(0, 0, 1920, 640);
const halo = bannerContext.createRadialGradient(960, 320, 20, 960, 320, 700);
halo.addColorStop(0, 'rgba(168,85,247,0.35)');
halo.addColorStop(1, 'rgba(0,0,0,0)');
bannerContext.fillStyle = halo;
bannerContext.fillRect(0, 0, 1920, 640);
bannerContext.font = display(170 * 0.48, 900);
const wordmarkWidth = 170 * 1.15 + bannerContext.measureText('CLUTCHIFY').width;
drawLogoFull(bannerContext, (1920 - wordmarkWidth) / 2, 290, 170);
bannerContext.fillStyle = BRAND.silver;
bannerContext.font = body(48, 700);
bannerContext.textAlign = 'center';
bannerContext.fillText(BRAND.slogan.toUpperCase(), 960, 470);
writeFileSync('assets/banner.png', banner.toBuffer('image/png'));
console.log('assets/logo.png and assets/banner.png written');
