// Plan first (2026-12-21). Pure helpers for editing a build outline before Build, and for the plan of a big change.
// The server checks an edited outline like the request itself (backend/lib/editedPlan.js); the approved steps of a change are
// appended to the change words, so every check of POST /:id/tweak covers them.

export interface EditablePlan { summary: string; features: string[]; style: string }
export interface ChangePlan { summary: string; steps: string[] }

export const PLAN_LIMITS = { summary: 400, feature: 120, features: 8, style: 200 } as const;
/** A change this long gets its plan shown first (same threshold as a new build's plan). */
export const CHANGE_PLAN_MIN_CHARS = 160;
/** Longest plan step, the same as the server's (backend/lib/changePlan.js MAX_STEP_CHARS). */
export const MAX_STEP_CHARS = 400;
const MAX_CHANGE_CHARS = 2000;

const one = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The outline as it will be sent: trimmed, capped, empty items dropped. Null when nothing is left. */
export function cleanPlanDraft(d: EditablePlan): EditablePlan | null {
  const summary = one(d.summary, PLAN_LIMITS.summary);
  const features = d.features.map((f) => one(f, PLAN_LIMITS.feature)).filter(Boolean).slice(0, PLAN_LIMITS.features);
  if (!summary && features.length === 0) return null;
  return { summary, features, style: one(d.style, PLAN_LIMITS.style) };
}

export const samePlan = (a: EditablePlan, b: EditablePlan) =>
  a.summary === b.summary && a.style === b.style && a.features.length === b.features.length && a.features.every((f, i) => f === b.features[i]);

export const shouldPlanChange = (words: string) => words.trim().length > CHANGE_PLAN_MIN_CHARS;

export function normalizeChangePlan(raw: unknown): ChangePlan | null {
  const o = raw as { summary?: unknown; steps?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  const summary = one(o.summary, 300);
  const steps = (Array.isArray(o.steps) ? o.steps : []).map((s) => one(s, MAX_STEP_CHARS)).filter(Boolean).slice(0, 6);
  return summary && steps.length ? { summary, steps } : null;
}

/** The change words with the steps the person approved, never over the server's limit (steps that do not fit are left out). */
export function changeWithPlan(words: string, steps: string[], heading: string): string {
  const base = words.trim().slice(0, MAX_CHANGE_CHARS);
  const clean = steps.map((s) => one(s, MAX_STEP_CHARS)).filter(Boolean);
  if (!clean.length) return base;
  let out = `${base}\n\n${heading}`;
  if (out.length >= MAX_CHANGE_CHARS) return base;
  for (const s of clean) {
    const line = `\n- ${s}`;
    if (out.length + line.length > MAX_CHANGE_CHARS) break;
    out += line;
  }
  return out === `${base}\n\n${heading}` ? base : out;
}
