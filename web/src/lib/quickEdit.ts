// Quick edit (server PR #711): a picked element's text, colours or text size saved straight into the app's code, with no AI and not
// counted as a change. Only while GET /api/projects/modes says quickEdit: true; otherwise the visual edit card sends every edit as a
// change, exactly as before (lib/visualEdit.ts). Pure helpers here (tested in quickEdit.test.mts); the card is
// components/plan/VisualEditCard.tsx and the request is made by the project page.

import { scopedChange, type PickedElement } from './visualEdit.ts';

export const MIN_SIZE = 8;
export const MAX_SIZE = 96;
export const SIZE_STEP = 2;

/** What a quick edit sets. Colours are #rrggbb, fontSize whole px in 8-96. */
export interface QuickSet { text?: string; color?: string; background?: string; fontSize?: number }
export interface QuickEditBody { element: { tag: string; text: string }; set: QuickSet }

/** The element's values as the card last saw them: what Undo puts back. */
export interface QuickValues { text: string; color: string; background: string; fontSize: number | null }

export type QuickEditOutcome =
  | { kind: 'saved'; bundle: string; commitSha?: string; previewUrl?: string }
  | { kind: 'unchanged' }
  | { kind: 'not_editable' }
  | { kind: 'failed' };

const clampSize = (n: number) => Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(n)));
const HEX = /^#[0-9a-f]{6}$/i;

/** A computed font size ("24px", "13.5px") as whole px clamped to 8-96, or null when there is none or it is not in px. */
export function parseSize(size: string | undefined | null): number | null {
  const m = /^(\d{1,4}(?:\.\d+)?)px$/.exec(String(size ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? clampSize(n) : null;
}

/** One press of A- (-1) or A+ (+1): 2 px, kept within 8-96. */
export function stepSize(current: number, dir: -1 | 1): number {
  return clampSize(current + dir * SIZE_STEP);
}

/** The request body, with every value checked the way the server checks it; null when nothing valid is left to set. */
export function quickEditBody(el: { tag: string }, currentText: string, set: QuickSet): QuickEditBody | null {
  const out: QuickSet = {};
  if (typeof set.text === 'string') {
    const t = set.text.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (t) out.text = t;
  }
  if (typeof set.color === 'string' && HEX.test(set.color)) out.color = set.color.toLowerCase();
  if (typeof set.background === 'string' && HEX.test(set.background)) out.background = set.background.toLowerCase();
  if (typeof set.fontSize === 'number' && Number.isFinite(set.fontSize)) out.fontSize = clampSize(set.fontSize);
  if (!Object.keys(out).length) return null;
  return { element: { tag: el.tag, text: currentText.slice(0, 300) }, set: out };
}

/** The edit that puts back what `set` changed, from the values the card remembered before it. */
export function inverseSet(before: QuickValues, set: QuickSet): QuickSet {
  const out: QuickSet = {};
  if (set.text !== undefined) out.text = before.text;
  if (set.color !== undefined) out.color = before.color;
  if (set.background !== undefined) out.background = before.background;
  if (set.fontSize !== undefined && before.fontSize !== null) out.fontSize = before.fontSize;
  return out;
}

/** The card's values after a saved edit. */
export function applySet(values: QuickValues, set: QuickSet): QuickValues {
  return {
    text: set.text ?? values.text,
    color: set.color ?? values.color,
    background: set.background ?? values.background,
    fontSize: set.fontSize ?? values.fontSize,
  };
}

/** The server's answer as one of four outcomes. `status` 200 with a body, or the error status with the error body. */
export function mapQuickEditResponse(status: number, data: unknown): QuickEditOutcome {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  if (status === 409 && d.code === 'not_editable') return { kind: 'not_editable' };
  if (status >= 200 && status < 300 && d.success === true) {
    if (d.unchanged === true) return { kind: 'unchanged' };
    if (typeof d.bundle === 'string' && d.bundle) {
      return {
        kind: 'saved',
        bundle: d.bundle,
        ...(typeof d.commitSha === 'string' && d.commitSha && { commitSha: d.commitSha }),
        ...(typeof d.previewUrl === 'string' && d.previewUrl && { previewUrl: d.previewUrl }),
      };
    }
  }
  return { kind: 'failed' };
}

/** POST /api/projects/:id/quick-edit through `post` (the api client: throws { status, data } on an error answer). Never throws. */
export async function requestQuickEdit(post: (path: string, body: Record<string, unknown>) => Promise<unknown>, projectId: string, body: QuickEditBody): Promise<QuickEditOutcome> {
  try {
    return mapQuickEditResponse(200, await post(`/api/projects/${encodeURIComponent(projectId)}/quick-edit`, body as unknown as Record<string, unknown>));
  } catch (err) {
    const e = err as { status?: unknown; data?: unknown } | null;
    return mapQuickEditResponse(typeof e?.status === 'number' ? e.status : 0, e?.data);
  }
}

/** "Send as a change" for a size the server could not set directly. */
export function sizeChange(el: PickedElement, px: number): string {
  return scopedChange(`Make the text size of this element ${clampSize(px)}px.`, el);
}
