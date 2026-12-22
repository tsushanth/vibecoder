// A picture with a change (parity item 6): a screenshot of the app or an example of what the maker wants. Sent once with that change
// as base64 (no data: prefix) and never stored by the server. The worker reads PNG, JPEG, WebP and GIF up to 15 MB.
const on = (v: string | undefined) => v === '1' || v === 'true';
export const TWEAK_PICTURE_UI: boolean = on(process.env.NEXT_PUBLIC_TWEAK_PICTURE_UI);
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const MAX_PICTURE_BYTES = 15 * 1024 * 1024;

export type PictureErrorKey = 'parity.picture.error.type' | 'parity.picture.error.size';

/** null when the file can be sent, else why not. */
export function pictureProblem(file: { type: string; size: number }): PictureErrorKey | null {
  if (!(PICTURE_TYPES as readonly string[]).includes(file.type)) return 'parity.picture.error.type';
  if (file.size > MAX_PICTURE_BYTES) return 'parity.picture.error.size';
  return null;
}

/** The base64 part of a data URL, or null for anything else. */
export function base64Of(dataUrl: unknown): string | null {
  if (typeof dataUrl !== 'string') return null;
  const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  return m ? m[1] : null;
}
