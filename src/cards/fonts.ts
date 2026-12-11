import { GlobalFonts } from '@napi-rs/canvas';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FONT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');
let registered = false;

/** Bundled OFL fonts, so rendering never depends on the host's installed fonts. */
export function ensureFonts(): void {
  if (registered) return;
  GlobalFonts.registerFromPath(path.join(FONT_DIR, 'Orbitron.ttf'), 'Orbitron');
  for (const weight of ['Medium', 'SemiBold', 'Bold']) {
    GlobalFonts.registerFromPath(path.join(FONT_DIR, `Rajdhani-${weight}.ttf`), 'Rajdhani');
  }
  registered = true;
}

export const FONT_DISPLAY = 'Orbitron';
export const FONT_BODY = 'Rajdhani';
