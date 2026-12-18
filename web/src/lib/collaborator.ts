// What the builder can send besides an app (server: backend/lib/collabFlow.js). The API only sends these to a client that says it
// can show them: "notes", what a build or change did, what was not checked and a next step; "answer", a reply in words instead of
// a build when the message asked for nothing to be made; "nextSteps", up to three ideas for what to ask for next (shown as chips).

export const COLLAB_CAPABILITIES: readonly string[] = ['notes', 'answer', 'nextSteps'];

/** What the builder said about a build or a change, in the language of the request. `unchanged`: a change that left every file as it was. */
export interface BuildNotes {
  changed?: string;
  unchecked?: string;
  next?: string;
  unchanged?: boolean;
}

const words = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** The notes from a stream event, or null when there is nothing to show. */
export function readNotes(raw: unknown): BuildNotes | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const unchanged = r.unchanged === true;
  const notes: BuildNotes = {};
  const changed = words(r.changed);
  const unchecked = words(r.unchecked);
  const next = words(r.next);
  if (changed && !unchanged) notes.changed = changed;
  if (unchecked) notes.unchecked = unchecked;
  if (next) notes.next = next;
  if (unchanged) notes.unchanged = true;
  return Object.keys(notes).length ? notes : null;
}

// "selfTest": after a new build, the build server tries the app at phone size (two visitors for a shared one, the main action and one more),
// makes one repair attempt for what failed, and lists what it could not try. Only the sentences come from the server (in the request's
// language); the headings are the site's.
export const SELF_TEST_CAPABILITY = 'selfTest';

export type SelfTestStatus = 'passed' | 'repaired' | 'failed' | 'not_repaired';

/** What was tried on a new app, what did not work (after the one repair attempt) and what could not be tried. */
export interface SelfTestList {
  tested: { status: 'passed' | 'repaired'; text: string }[];
  failed: { status: 'failed' | 'not_repaired'; text: string }[];
  untested: string[];
  /** The sentences were machine-translated. */
  machine: boolean;
  /** Language of the sentences, for `lang` on the list. */
  lang?: string;
}

const MAX_SELF_TEST_LINES = 12;

/** The list from a stream event, or null when there is nothing to show. Unknown statuses and blank sentences are dropped. */
export function readSelfTest(raw: unknown): SelfTestList | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const items = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const tested = items(r.tested)
    .map((x) => ({ status: x.status, text: words(x.text) }))
    .filter((x): x is { status: 'passed' | 'repaired'; text: string } => (x.status === 'passed' || x.status === 'repaired') && !!x.text)
    .slice(0, MAX_SELF_TEST_LINES);
  const failed = items(r.failed)
    .map((x) => ({ status: x.status, text: words(x.text) }))
    .filter((x): x is { status: 'failed' | 'not_repaired'; text: string } => (x.status === 'failed' || x.status === 'not_repaired') && !!x.text)
    .slice(0, MAX_SELF_TEST_LINES);
  const untested = (Array.isArray(r.untested) ? r.untested : []).map(words).filter((x): x is string => !!x).slice(0, MAX_SELF_TEST_LINES);
  if (!tested.length && !failed.length && !untested.length) return null;
  const lang = words(r.lang);
  return { tested, failed, untested, machine: r.machine === true, ...(lang && { lang }) };
}

/** One suggested next change. `label` and `prompt` are English from the server; the site may have its own words for `id`. */
export interface NextStep {
  id: string;
  label: string;
  prompt: string;
}

export const MAX_NEXT_STEPS = 3;

/** The suggestions from a stream event: well-formed items only (non-blank id, label and prompt), no repeated id, at most three. */
export function readNextSteps(raw: unknown): NextStep[] {
  if (!Array.isArray(raw)) return [];
  const out: NextStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = words(r.id);
    const label = words(r.label);
    const prompt = words(r.prompt);
    if (!id || !label || !prompt || out.some((s) => s.id === id)) continue;
    out.push({ id, label, prompt });
    if (out.length === MAX_NEXT_STEPS) break;
  }
  return out;
}

/** The one-line summary that comes with the notes, or undefined. It repeats the notes, so it is kept but not shown. */
export function readSummary(raw: unknown): string | undefined {
  return words(raw);
}

/** The words of a reply, or null when there are none. */
export function readReply(raw: unknown): string | null {
  return words(raw) ?? null;
}

/** A follow-up in the build thread. `done` is null while it runs. */
export interface TurnOutcome {
  done: boolean | null;
  reply?: string;
  notes?: BuildNotes | null;
  /** Ideas for the next change, only when the server sent them. */
  nextSteps?: NextStep[];
  summary?: string;
}

/** Whether a turn made a new version of the app: it went through, was not just answered in words, and changed a file. */
export function changedApp(turn: TurnOutcome): boolean {
  return turn.done === true && !turn.reply && !turn.notes?.unchanged;
}

/** The version a turn produced. The first build is version 1; only turns that changed the app count. */
export function versionAfter(turns: TurnOutcome[], index: number): number {
  return 1 + turns.slice(0, index + 1).filter(changedApp).length;
}
