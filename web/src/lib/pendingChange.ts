// A change keeps building on the server when the tab is reloaded or closed while it runs. What was sent is remembered in this
// browser until the page learns how it ended; on return the server is asked (change-status), and when it no longer knows
// (restarted, or older than a day) the version history is the evidence. Browser storage can be blocked: then nothing is kept
// and the page behaves as before.

import { readNotes, readReply, type BuildNotes } from './collaborator.ts';

export interface PendingChange {
  words: string;
  sentAt: number;
}

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const POLL_MS = 5_000;
export const GIVE_UP_MS = 10 * 60_000;
/** A change the server does not know about and that left no version this long after it was sent is not coming. */
export const LOST_MS = 3 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;
const CLOCK_SLACK_MS = 2 * 60_000;
const MATCH_CHARS = 80;
const key = (projectId: string) => `vb_change_${projectId}`;

function local(): KV | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function keepChange(projectId: string, words: string, now = Date.now(), store: KV | null = local()): void {
  try {
    store?.setItem(key(projectId), JSON.stringify({ words, sentAt: now }));
  } catch {}
}

export function clearChange(projectId: string, store: KV | null = local()): void {
  try {
    store?.removeItem(key(projectId));
  } catch {}
}

export function readChange(projectId: string, now = Date.now(), store: KV | null = local()): PendingChange | null {
  try {
    const raw = store?.getItem(key(projectId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<PendingChange>;
    if (typeof v.words !== 'string' || !v.words.trim() || typeof v.sentAt !== 'number' || now - v.sentAt >= KEEP_MS) {
      clearChange(projectId, store);
      return null;
    }
    return { words: v.words, sentAt: v.sentAt };
  } catch {
    return null;
  }
}

export interface VersionLine {
  message: string;
  date: string;
}

const firstLine = (s: string) => s.trim().split('\n')[0].trim();

/** A version made by these words, no older than the moment they were sent (with room for a wrong clock). */
export function landed(history: VersionLine[], change: PendingChange): boolean {
  const wanted = firstLine(change.words).slice(0, MATCH_CHARS);
  if (!wanted) return false;
  return history.some(
    (v) => v.message.startsWith('Tweak:') && firstLine(v.message.slice('Tweak:'.length)).startsWith(wanted) && Date.parse(v.date) >= change.sentAt - CLOCK_SLACK_MS,
  );
}

export type ChangeNews =
  | { kind: 'applied'; notes: BuildNotes | null }
  | { kind: 'answered'; reply: string }
  | { kind: 'failed' }
  /** Nothing could be established (offline): keep it and ask again the next time. */
  | { kind: 'unconfirmed' }
  /** The page was left while following. */
  | { kind: 'stopped' };

export interface FollowDeps {
  change: PendingChange;
  /** POST change-status; throws when the server cannot be asked. */
  status: () => Promise<{ state?: string; notes?: unknown; reply?: unknown }>;
  /** The version history; null when it could not be read. */
  versions: () => Promise<VersionLine[] | null>;
  stopped: () => boolean;
  /** Told once, when the change turns out to be still running (or not yet known to have ended). */
  onRunning: () => void;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

const attempt = async <T>(call: () => Promise<T>): Promise<T | null> => {
  try {
    return await call();
  } catch {
    return null;
  }
};

export async function followChange({ change, status, versions, stopped, onRunning, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: FollowDeps): Promise<ChangeNews> {
  let waited = 0;
  let told = false;
  for (;;) {
    const said = await attempt(status);
    if (stopped()) return { kind: 'stopped' };
    if (said?.state === 'applied' || said?.state === 'unchanged') {
      const raw = said.state === 'unchanged' ? { ...(said.notes as object), unchanged: true } : said.notes;
      return { kind: 'applied', notes: readNotes(raw) };
    }
    if (said?.state === 'answered') {
      const reply = readReply(said.reply);
      return reply ? { kind: 'answered', reply } : { kind: 'failed' };
    }
    if (said?.state !== 'running') {
      const history = await attempt(versions);
      if (stopped()) return { kind: 'stopped' };
      if (history && landed(history, change)) return { kind: 'applied', notes: null };
      if (said?.state === 'failed') return { kind: 'failed' };
      if (now() - change.sentAt >= LOST_MS) return said && history ? { kind: 'failed' } : { kind: 'unconfirmed' };
    }
    if (waited >= GIVE_UP_MS) return { kind: 'unconfirmed' };
    if (!told) {
      told = true;
      onRunning();
    }
    await wait(POLL_MS);
    waited += POLL_MS;
    if (stopped()) return { kind: 'stopped' };
  }
}
