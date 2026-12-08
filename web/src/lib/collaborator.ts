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
