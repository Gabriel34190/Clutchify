import { createCanvas, loadImage } from '@napi-rs/canvas';
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { media, type Media } from '../db/schema.js';
import { UserError } from '../lib/errors.js';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export type MediaKind = 'team_logo' | 'team_banner' | 'player_avatar' | 'tournament_logo' | 'tournament_banner' | 'bracket_background' | 'event_image';

const MAX_DIMENSIONS: Record<MediaKind, { w: number; h: number }> = {
  team_logo: { w: 512, h: 512 },
  player_avatar: { w: 768, h: 768 },
  tournament_logo: { w: 512, h: 512 },
  team_banner: { w: 1600, h: 640 },
  tournament_banner: { w: 1600, h: 640 },
  bracket_background: { w: 1920, h: 1080 },
  event_image: { w: 1600, h: 900 },
};

export interface UploadInput {
  url: string;
  contentType?: string | null;
  size: number;
}

/**
 * Downloads a Discord attachment, verifies it is a real image, downsizes it and
 * re-encodes it as PNG. Only Discord CDN hosts are fetched (no SSRF).
 */
export async function fetchAndNormalizeImage(input: UploadInput, kind: MediaKind): Promise<{ data: Buffer; width: number; height: number }> {
  if (input.size > MAX_UPLOAD_BYTES) throw new UserError('Image trop lourde (8 Mo maximum).');
  if (input.contentType && !ALLOWED_TYPES.includes(input.contentType.split(';')[0]!.trim())) {
    throw new UserError('Format non supporté : utilise une image PNG, JPEG, WEBP ou GIF.');
  }
  const url = new URL(input.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) {
    throw new UserError('Source d’image non autorisée.');
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new UserError('Impossible de télécharger l’image, réessaie.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_UPLOAD_BYTES) throw new UserError('Image trop lourde (8 Mo maximum).');
  return normalizeImage(buf, kind);
}

export async function normalizeImage(buf: Buffer, kind: MediaKind): Promise<{ data: Buffer; width: number; height: number }> {
  let img;
  try {
    img = await loadImage(buf);
  } catch {
    throw new UserError('Ce fichier n’est pas une image valide.');
  }
  if (!img.width || !img.height) throw new UserError('Ce fichier n’est pas une image valide.');
  const max = MAX_DIMENSIONS[kind];
  const scale = Math.min(1, max.w / img.width, max.h / img.height);
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  return { data: canvas.toBuffer('image/png'), width, height };
}

export async function storeMedia(
  db: DbOrTx,
  guildId: string,
  kind: MediaKind,
  img: { data: Buffer; width: number; height: number },
  uploadedBy: string,
): Promise<Media> {
  const [row] = await db
    .insert(media)
    .values({ guildId, kind, mime: 'image/png', width: img.width, height: img.height, data: img.data, uploadedBy })
    .returning();
  return row!;
}

export async function getMedia(db: DbOrTx, guildId: string, id: string | null | undefined): Promise<Media | undefined> {
  if (!id) return undefined;
  const [row] = await db.select().from(media).where(and(eq(media.id, id), eq(media.guildId, guildId)));
  return row;
}

export async function deleteMedia(db: DbOrTx, guildId: string, id: string | null | undefined): Promise<void> {
  if (!id) return;
  await db.delete(media).where(and(eq(media.id, id), eq(media.guildId, guildId)));
}
