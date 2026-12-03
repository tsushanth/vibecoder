// Plain notes about a finished build (for example "the browser test could not run", "your reference picture was not used"), as the backend
// sends them with the build result. The text comes from the server; this only checks its shape and size so a malformed answer shows nothing.

export interface BuildNote {
  code: string;
  text: string;
}

const MAX_NOTES = 3;
const MAX_TEXT = 300;

export function normalizeNotes(raw: unknown): BuildNote[] {
  if (!Array.isArray(raw)) return [];
  const out: BuildNote[] = [];
  for (const n of raw) {
    if (!n || typeof n !== 'object') continue;
    const { code, text } = n as { code?: unknown; text?: unknown };
    if (typeof text !== 'string' || !text.trim()) continue;
    out.push({ code: typeof code === 'string' ? code.slice(0, 60) : '', text: text.trim().slice(0, MAX_TEXT) });
    if (out.length >= MAX_NOTES) break;
  }
  return out;
}

/** The step a build is in, from the phase name the server sends. Matches the start of the name, so "fix" and "fixing" are the same step. */
export const BUILD_STEPS = ['generate', 'validate', 'fix', 'polish', 'verify'] as const;
export function buildStepIndex(phase: string): number {
  const p = (phase || '').toLowerCase();
  return BUILD_STEPS.findIndex((name) => p.startsWith(name.slice(0, 3)));
}
