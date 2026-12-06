// A screenshot added on /from-screenshot before the person has an account, carried through sign-up or sign-in to the Create page,
// which starts the build from it (the same hand-off as lib/pendingPrompt.ts does for text).
//
// A picture is far too big for sessionStorage / localStorage (5 MB, shared with everything else), so it is kept in IndexedDB, with
// a copy in memory for the case where IndexedDB is blocked (a signed-in person is only moving to the next page, which memory
// survives). Like the pending prompt it expires after 24 hours and is removed the moment it is read, so a build starts from it
// exactly once and nothing stays behind in the browser. Every access is guarded: storage can be missing or full, and the page
// then asks the person to add the picture again.

export const PENDING_SCREENSHOT_KEY = 'screenshot';
export const PENDING_SCREENSHOT_TTL_MS = 24 * 60 * 60 * 1000;
export const PENDING_NOTE_MAX = 500;

export interface PendingScreenshot {
  /** JPEG, base64 without the "data:" prefix: the exact picture that was shown to the person. */
  image: string;
  /** The optional note, already trimmed. */
  note: string;
}

interface Stored extends PendingScreenshot {
  t: number;
}

/** The little key-value surface this needs; IndexedDB in the browser, a Map in tests. */
export interface PendingBackend {
  put(key: string, value: Stored): Promise<void>;
  get(key: string): Promise<Stored | null>;
  del(key: string): Promise<void>;
}

const DB_NAME = 'vibebuild-pending';
const STORE = 'pending';

function idbBackend(): PendingBackend | null {
  if (typeof indexedDB === 'undefined') return null;
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const run = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    put: async (k, v) => { await run('readwrite', (s) => s.put(v, k)); },
    get: async (k) => ((await run('readonly', (s) => s.get(k))) as Stored | undefined) ?? null,
    del: async (k) => { await run('readwrite', (s) => s.delete(k)); },
  };
}

const memory = new Map<string, Stored>();
const memoryBackend: PendingBackend = {
  put: async (k, v) => { memory.set(k, v); },
  get: async (k) => memory.get(k) ?? null,
  del: async (k) => { memory.delete(k); },
};

/** What the page uses: memory always, IndexedDB as well when the browser lets us. */
export function browserBackends(): PendingBackend[] {
  const idb = idbBackend();
  return idb ? [memoryBackend, idb] : [memoryBackend];
}

function valid(v: unknown, now: number): v is Stored {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  if (typeof r.image !== 'string' || r.image.length === 0 || typeof r.note !== 'string' || typeof r.t !== 'number') return false;
  if (now - r.t > PENDING_SCREENSHOT_TTL_MS || r.t > now + 60_000) return false;
  return true;
}

/** Keep a picture for the sign-up round trip. Resolves true when at least one place took it. */
export async function savePendingScreenshot(
  value: PendingScreenshot,
  backends: PendingBackend[] = browserBackends(),
  now = Date.now(),
): Promise<boolean> {
  if (!value.image) return false;
  const rec: Stored = { image: value.image, note: value.note.trim().slice(0, PENDING_NOTE_MAX), t: now };
  let kept = false;
  for (const b of backends) {
    try {
      await b.put(PENDING_SCREENSHOT_KEY, rec);
      kept = true;
    } catch { /* blocked or full */ }
  }
  return kept;
}

async function clearAll(backends: PendingBackend[]): Promise<void> {
  for (const b of backends) {
    try { await b.del(PENDING_SCREENSHOT_KEY); } catch { /* blocked */ }
  }
}

/** The stored picture, removed from every place so a build is started from it exactly once. Null when there is none or it is stale. */
export async function takePendingScreenshot(
  backends: PendingBackend[] = browserBackends(),
  now = Date.now(),
): Promise<PendingScreenshot | null> {
  let found: Stored | null = null;
  for (const b of backends) {
    try {
      const v = await b.get(PENDING_SCREENSHOT_KEY);
      if (!found && valid(v, now)) found = v;
    } catch { /* blocked */ }
  }
  await clearAll(backends);
  return found ? { image: found.image, note: found.note } : null;
}

/** Remove a picture without using it (the person removed it, or it expired). */
export async function clearPendingScreenshot(backends: PendingBackend[] = browserBackends()): Promise<void> {
  await clearAll(backends);
}
