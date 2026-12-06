// The picture side of /from-screenshot: what is accepted, how it is read from a paste or a drop, how it is shrunk before it
// leaves the browser, and the text that is sent as the build description. The page component only wires these to the screen.
//
// What leaves the browser is a JPEG that was re-drawn on a canvas, so camera data (location, device) in the original is not in it.
// The backend and the build box still apply their own limits (28,000,000 base64 characters at the API; the build box skips pictures
// over 15 MB and formats it cannot read, see backend/routes/projects.routes.js MAX_REFERENCE_IMAGE_CHARS).

import { DEFAULT_BUILD_PROMPT, NOTE_MAX, NOTE_PREFIX } from './fromScreenshotCopy.ts';

/** Formats the build box can read. HEIC is not sent on, so it is refused here instead of being silently dropped later. */
export const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
/** Same ceiling the build box applies to a picture file. */
export const MAX_INPUT_BYTES = 15 * 1024 * 1024;
/** The API refuses a base64 picture longer than this (backend MAX_REFERENCE_IMAGE_CHARS). */
export const MAX_BASE64_CHARS = 28_000_000;
/**
 * The picture is shrunk to fit this box before it is sent. The research report suggested 1600 px; a full-page screenshot is tall
 * (1280 x 5000 is common), and 1600 on the long side would make its text unreadable, so the height limit is larger. Tunable;
 * the fidelity check (docs/from-screenshot-fidelity-plan) is where to learn whether it should change.
 */
export const MAX_WIDTH = 1600;
export const MAX_HEIGHT = 3200;
export const JPEG_QUALITY = 0.85;

const EXT_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export interface FileLike {
  type?: string;
  size: number;
  name?: string;
}

export type CheckResult = { ok: true; type: string } | { ok: false; reason: 'type' | 'size' | 'empty' };

/** The picture's type: the browser's own label, else (when it gives none, as some drags do) the file extension. */
export function resolveType(file: FileLike): string {
  const t = (file.type || '').toLowerCase();
  if (t) return t === 'image/jpg' ? 'image/jpeg' : t;
  const ext = (file.name || '').toLowerCase().split('.').pop() || '';
  return EXT_TYPES[ext] || '';
}

/** Type and size check, done before the file is read. */
export function checkImageFile(file: FileLike): CheckResult {
  const type = resolveType(file);
  if (!(ACCEPTED_TYPES as readonly string[]).includes(type)) return { ok: false, reason: 'type' };
  if (!(file.size > 0)) return { ok: false, reason: 'empty' };
  if (file.size > MAX_INPUT_BYTES) return { ok: false, reason: 'size' };
  return { ok: true, type };
}

interface ItemLike<F> {
  kind: string;
  type: string;
  getAsFile(): F | null;
}
interface TransferLike<F> {
  items?: ArrayLike<ItemLike<F>> | null;
  files?: ArrayLike<F> | null;
}

/**
 * The first picture in a paste or a drop. Files are preferred (a drop, or a paste of a copied file); a screenshot copied to the
 * clipboard arrives as an item of kind "file" with an image type. Text and other files are ignored, so pasting text in the note
 * box still works normally.
 */
export function imageFromTransfer<F extends FileLike>(data: TransferLike<F> | null | undefined): F | null {
  if (!data) return null;
  const items = data.items ? Array.from(data.items) : [];
  for (const item of items) {
    if (item.kind === 'file' && item.type.toLowerCase().startsWith('image/')) {
      const f = item.getAsFile();
      if (f) return f;
    }
  }
  const files = data.files ? Array.from(data.files) : [];
  for (const f of files) {
    if (resolveType(f).startsWith('image/')) return f;
  }
  return null;
}

/** Size that fits the box, never enlarged, never below 1 px, aspect ratio kept. */
export function fitWithin(width: number, height: number, maxW = MAX_WIDTH, maxH = MAX_HEIGHT): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 1, height: 1 };
  const scale = Math.min(1, maxW / width, maxH / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The build description: the default instruction, plus the person's note when there is one. Always within the endpoint's limit. */
export function buildPrompt(note: string | null | undefined): string {
  const n = (note || '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
  return n ? `${DEFAULT_BUILD_PROMPT} ${NOTE_PREFIX}${n}` : DEFAULT_BUILD_PROMPT;
}

/** Browser pieces, injected so the preparation steps can be tested without a canvas. */
export interface ImageEnv {
  decode(file: File): Promise<{ width: number; height: number }>;
  /** Draw the decoded picture at the given size on a white background and return JPEG base64 (no "data:" prefix). */
  encode(file: File, width: number, height: number): Promise<string>;
}

export type PrepareResult =
  | { ok: true; base64: string; width: number; height: number }
  | { ok: false; reason: 'type' | 'size' | 'empty' | 'unreadable' };

/** Check, decode, shrink and re-encode a picture. The result is what is previewed and what is sent. */
export async function prepareScreenshot(file: File, env: ImageEnv): Promise<PrepareResult> {
  const checked = checkImageFile(file);
  if (!checked.ok) return checked;
  try {
    const { width: w, height: h } = await env.decode(file);
    if (!(w > 0) || !(h > 0)) return { ok: false, reason: 'unreadable' };
    const { width, height } = fitWithin(w, h);
    const base64 = await env.encode(file, width, height);
    if (!base64 || base64.length > MAX_BASE64_CHARS) return { ok: false, reason: base64 ? 'size' : 'unreadable' };
    return { ok: true, base64, width, height };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}

/** The real browser environment: createImageBitmap when there is one (it also applies the picture's rotation), else an <img> element. */
export function browserImageEnv(): ImageEnv {
  async function load(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
      } catch { /* fall through to the element route */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
  }
  return {
    async decode(file) {
      const l = await load(file);
      l.close();
      return { width: l.width, height: l.height };
    },
    async encode(file, width, height) {
      const l = await load(file);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no canvas');
        ctx.fillStyle = '#ffffff'; // transparent pixels would turn black in a JPEG
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(l.source, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
        return dataUrl.split(',')[1] || '';
      } finally {
        l.close();
      }
    },
  };
}
