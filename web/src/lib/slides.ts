// Slides mode and "Attach a document" (both switched on by the API: GET /api/projects/modes). With both off the Create page is
// exactly as before. Pure helpers here (tested in slides.test.mts); the components live in components/builder/.

export interface Modes {
  slides: boolean;
  sourceDoc: boolean;
  /** Quick edit in the visual edit card (lib/quickEdit.ts). */
  quickEdit: boolean;
  /** Dashboard from a spreadsheet (lib/dataDash.ts). Optional so callers that predate it read as off. */
  dataDash?: boolean;
  /** "Download for Google Play" in the project page's export actions (lib/playExport.ts). Optional so callers that predate it read as off. */
  aabExport?: boolean;
}

export const MODES_OFF: Modes = { slides: false, sourceDoc: false, quickEdit: false, dataDash: false, aabExport: false };

/**
 * Which optional modes the API takes right now. Any failure (a 404 from an API that predates the route, a network error, a
 * changed shape) is "both off". `override` is a development-only switch (NEXT_PUBLIC_MODES_OVERRIDE=slides,sourceDoc,quickEdit,dataDash,aabExport) for
 * seeing the controls before the server turns them on; it is ignored in production builds.
 */
export async function loadModes(get: (path: string) => Promise<unknown>, override?: string | null, dev = false): Promise<Modes> {
  if (dev && override) {
    const on = override.split(',').map((s) => s.trim());
    return { slides: on.includes('slides'), sourceDoc: on.includes('sourceDoc'), quickEdit: on.includes('quickEdit'), dataDash: on.includes('dataDash'), aabExport: on.includes('aabExport') };
  }
  try {
    const r = (await get('/api/projects/modes')) as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return MODES_OFF;
    return { slides: r.slides === true, sourceDoc: r.sourceDoc === true, quickEdit: r.quickEdit === true, dataDash: r.dataDash === true, aabExport: r.aabExport === true };
  } catch {
    return MODES_OFF;
  }
}

export type OutputType = 'app' | 'slides' | 'dashboard';

export interface SourceDoc {
  name: string;
  /** The file as base64 (no data: prefix). */
  data: string;
}

export const SOURCE_EXTENSIONS = ['pdf', 'pptx', 'docx', 'txt', 'md', 'csv'] as const;
export const SOURCE_ACCEPT = SOURCE_EXTENSIONS.map((e) => `.${e}`).join(',');
export const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

export type SourceErrorCode = 'source_type' | 'source_too_large' | 'source_unreadable' | 'source_empty' | 'source_missing';

/** The same checks the API makes first (lib/sourceDoc.js): a known extension, at most 10 MB. null when the file may be sent. */
export function checkSourceFile(name: string, size: number): SourceErrorCode | null {
  const ext = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  if (!(SOURCE_EXTENSIONS as readonly string[]).includes(ext)) return 'source_type';
  if (size > MAX_SOURCE_BYTES) return 'source_too_large';
  if (size === 0) return 'source_empty';
  return null;
}

/** Message key (under `slides.doc.errors`) for a refusal code; source_missing reads as "could not be read". null for other codes. */
export function sourceErrorKey(code: unknown): string | null {
  switch (code) {
    case 'source_type': return 'slides.doc.errors.type';
    case 'source_too_large': return 'slides.doc.errors.tooLarge';
    case 'source_unreadable':
    case 'source_missing': return 'slides.doc.errors.unreadable';
    case 'source_empty': return 'slides.doc.errors.empty';
    default: return null;
  }
}

/** The build server's English failure lines for a deck (worker/server.js), shown translated. null for any other message. */
const SERVER_LINES: Record<string, string> = {
  'The slides could not be made. Please try again.': 'slides.errors.build',
  'Could not apply the change to the slides. Please try again.': 'slides.errors.change',
  'The PDF could not be made right now. Please try again.': 'slides.errors.pdf',
  'This project is not a slide deck': 'slides.errors.notDeck',
};
export function slidesErrorKey(message: unknown): string | null {
  return typeof message === 'string' ? SERVER_LINES[message.trim()] ?? null : null;
}

/** Message key for a failed deck download. */
export function downloadErrorKey(format: 'pptx' | 'pdf', status: number, code: unknown): string {
  if (code === 'not_a_deck' || (status === 404 && code !== 'not_found')) return 'slides.errors.notDeck';
  return format === 'pdf' ? 'slides.errors.pdf' : 'slides.errors.build';
}

/** The file name a download is saved as: from Content-Disposition, else "slides.<ext>". */
export function downloadName(disposition: string | null, format: 'pptx' | 'pdf'): string {
  const m = disposition?.match(/filename="?([^";]+)"?/i);
  const name = m?.[1]?.trim();
  return name && /^[\w.-]+$/.test(name) ? name : `slides.${format}`;
}
