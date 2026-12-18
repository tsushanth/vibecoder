// Questions that don't stop the build: the app is built at once with a recommended default for each open question, and the
// questions are shown next to the preview. Keeping the default changes nothing; another answer is a follow-up change.

/** Tells the API this page can show open questions after a build (body `capabilities`). */
export const OPEN_QUESTION_CAPABILITIES = ['openQuestions'];
export const OPEN_ANSWER_MAX_CHARS = 300;

export interface OpenOption {
  id: string;
  label: string;
  result: string;
  recommended: boolean;
}

export type OpenStatus = 'open' | 'kept' | 'changing' | 'answered';

export interface OpenQuestion {
  id: string;
  status: OpenStatus;
  question: string;
  options: OpenOption[];
  /** Hint for the person's own words, or null when only the options fit. */
  free: string | null;
  /** The recommended option's label: what the app uses now. */
  usingNow: string;
}

const STATUSES: OpenStatus[] = ['open', 'kept', 'changing', 'answered'];
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Usable open questions from a result event or a progress answer (anything malformed is dropped). */
export function parseOpenQuestions(raw: unknown): OpenQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: OpenQuestion[] = [];
  for (const q of raw.slice(0, 3)) {
    if (!q || typeof q !== 'object') continue;
    const r = q as Record<string, unknown>;
    const id = str(r.id);
    const question = str(r.question);
    const status = STATUSES.includes(r.status as OpenStatus) ? (r.status as OpenStatus) : null;
    const options = (Array.isArray(r.options) ? r.options : [])
      .map((o) => ({ id: str(o?.id), label: str(o?.label), result: str(o?.result), recommended: o?.recommended === true }))
      .filter((o) => o.id && o.label)
      .slice(0, 4);
    if (!id || !question || !status || !options.length) continue;
    const free = str(r.free) || null;
    if (options.length < 2 && !free) continue;
    out.push({ id, status, question, options, free, usingNow: str(r.usingNow) || options.find((o) => o.recommended)?.label || '' });
  }
  return out;
}

/** What answering this way does: keep the default (no change) or make a change with this label in the chat. */
export function answerPlan(q: OpenQuestion, a: { option: string } | { text: string }): { keep: true } | { change: { questionId: string; option?: string; text?: string; label: string } } | null {
  if ('option' in a) {
    const o = q.options.find((x) => x.id === a.option);
    if (!o) return null;
    return o.recommended ? { keep: true } : { change: { questionId: q.id, option: o.id, label: o.label } };
  }
  const text = a.text.trim().slice(0, OPEN_ANSWER_MAX_CHARS);
  if (!text || !q.free) return null;
  return { change: { questionId: q.id, text, label: text } };
}

/** The list with one question's status changed (the server's list replaces it when one comes back). */
export const withStatus = (list: OpenQuestion[], id: string, status: OpenStatus): OpenQuestion[] => list.map((q) => (q.id === id ? { ...q, status } : q));
