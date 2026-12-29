// Visual edit (Lovable Visual Edits, 2026-12-21): tap an element in the preview, then change its text or colour, or describe a
// change for that element only. The preview frame's reporter (lib/previewErrors.ts, deploy-server/previewErrors.js) picks the
// element after the page asks with { vb: 'pick-start' } and answers { vb: 'picked', ... }. Every edit is sent as an ordinary change
// whose words name the element, so all checks of POST /:id/tweak apply and it counts as a change like any other.

export const PICK_START = { vb: 'pick-start' } as const;
export const PICK_STOP = { vb: 'pick-stop' } as const;
const MAX_CHANGE = 2000;

/** `size` is the computed font size ("24px"), sent by newer preview reporters only. */
export interface PickedElement { tag: string; text: string; path: string; html: string; color: string; bg: string; size?: string }

const flat = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max * 2).replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, max) : '');

/** One picked element out of a frame message, or null for anything else. Everything in it is the app's own text: shown as text only. */
export function readPickMessage(data: unknown): PickedElement | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.vb !== 'picked') return null;
  const tag = flat(d.tag, 20).toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(tag)) return null;
  const size = flat(d.size, 20);
  return { tag, text: flat(d.text, 200), path: flat(d.path, 200), html: flat(d.html, 500), color: flat(d.color, 40), bg: flat(d.bg, 40), ...(/^\d{1,4}(?:\.\d+)?px$/.test(size) && { size }) };
}

/** A short name for the element, for the chip above the change box. */
export function elementLabel(el: PickedElement): string {
  const words = el.text.length > 40 ? `${el.text.slice(0, 40)}…` : el.text;
  return words ? `<${el.tag}> “${words}”` : `<${el.tag}>`;
}

function context(el: PickedElement, room: number): string {
  const parts = [`Element: <${el.tag}>`, el.path && `Where: ${el.path}`, el.text && `Its text: "${el.text}"`, el.html && `Its HTML: ${el.html}`];
  let out = '';
  for (const p of parts.filter(Boolean) as string[]) {
    const next = out ? `${out}\n${p}` : p;
    if (next.length > room) break;
    out = next;
  }
  return out;
}

/** The change words scoped to the picked element; the element's details are shortened to fit the server's limit. */
export function scopedChange(words: string, el: PickedElement): string {
  const base = words.trim().slice(0, MAX_CHANGE);
  const head = `${base}\n\nChange only this one element of the page and leave everything else as it is.\n`;
  const room = MAX_CHANGE - head.length;
  if (room < 30) return base;
  return head + context(el, room);
}

/** Replace the element's text exactly. */
export function textChange(el: PickedElement, newText: string): string {
  const t = newText.replace(/\s+/g, ' ').trim().slice(0, 300);
  return scopedChange(`Change the text of this element from "${el.text}" to "${t}". Keep its style.`, el);
}

/** Set the text or background colour of the element. `hex` is #rrggbb. */
export function colourChange(el: PickedElement, which: 'text' | 'background', hex: string): string {
  const h = /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : '#000000';
  return scopedChange(which === 'text' ? `Make the text colour of this element ${h}.` : `Make the background colour of this element ${h}.`, el);
}

/** "rgb(12, 34, 56)" or "rgba(...)" from getComputedStyle as #rrggbb, or the fallback. */
export function toHex(css: string, fallback = '#000000'): string {
  const m = /^rgba?\((\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})(?:,\s*([\d.]+))?\)$/.exec(css.trim());
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return fallback;
  return '#' + [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('');
}
