// What the builder can send besides an app (server: backend/lib/collabFlow.js). The API only sends these to a client that says it
// can show them: "notes", what a build or change did, what was not checked and a next step; "answer", a reply in words instead of
// a build when the message asked for nothing to be made.

export const COLLAB_CAPABILITIES: readonly string[] = ['notes', 'answer'];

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

/** The words of a reply, or null when there are none. */
export function readReply(raw: unknown): string | null {
  return words(raw) ?? null;
}

/** A follow-up in the build thread. `done` is null while it runs. */
export interface TurnOutcome {
  done: boolean | null;
  reply?: string;
  notes?: BuildNotes | null;
}

/** Whether a turn made a new version of the app: it went through, was not just answered in words, and changed a file. */
export function changedApp(turn: TurnOutcome): boolean {
  return turn.done === true && !turn.reply && !turn.notes?.unchanged;
}

/** The version a turn produced. The first build is version 1; only turns that changed the app count. */
export function versionAfter(turns: TurnOutcome[], index: number): number {
  return 1 + turns.slice(0, index + 1).filter(changedApp).length;
}
