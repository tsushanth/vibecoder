// The lock the Supabase auth client takes around every read or refresh of the saved login ("lock:sb-<ref>-auth-token").
//
// @supabase/auth-js 2.97's default navigatorLock gives up after 10 s when the lock is never released (an orphaned lock
// left by a component that unmounted mid-call, or a refresh that hung) and throws. One of the callers that hits it is
// auth-js's own fire-and-forget step inside onAuthStateChange, which has no catch, so the page gets an unhandled
// rejection and the session never loads. Later auth-js releases fix this the same way as here: when our wait times out,
// take the lock over with { steal: true } and carry on (supabase/supabase#42505).

type HeldLock = { name: string } | null;
type LockOptions = { mode: 'exclusive'; ifAvailable?: boolean; signal?: AbortSignal; steal?: boolean };
export type LockManagerLike = {
  request<T>(name: string, options: LockOptions, callback: (lock: HeldLock) => Promise<T>): Promise<T>;
};

// auth-js recognises a lock timeout by `isAcquireTimeout` (see LockAcquireTimeoutError in auth-js lib/locks).
export class AuthLockTimeoutError extends Error {
  readonly isAcquireTimeout = true;
  constructor(message: string) {
    super(message);
    this.name = 'AuthLockTimeoutError';
  }
}

const isAbortError = (e: unknown) => e !== null && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';

// Same contract as auth-js's LockFunc: (name, acquireTimeout, fn). acquireTimeout < 0 waits forever, 0 fails at once
// when the lock is busy, > 0 waits that long and then takes the lock over instead of failing.
export function createRecoveringLock(getLocks: () => LockManagerLike | undefined, warn: (msg: string) => void = console.warn) {
  return async function recoveringLock<R>(name: string, acquireTimeout: number, fn: () => Promise<R>): Promise<R> {
    const locks = getLocks();
    if (!locks) return await fn();

    if (acquireTimeout === 0) {
      return await locks.request(name, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) throw new AuthLockTimeoutError(`Acquiring an exclusive Navigator LockManager lock "${name}" immediately failed`);
        return await fn();
      });
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (acquireTimeout > 0) timer = setTimeout(() => controller.abort(), acquireTimeout);
    let acquired = false;
    let work: Promise<R> | undefined;
    await Promise.resolve();
    try {
      return await locks.request(
        name,
        acquireTimeout > 0 ? { mode: 'exclusive', signal: controller.signal } : { mode: 'exclusive' },
        async () => {
          // A null lock here means a browser that does not follow the spec; auth-js runs fn anyway, and so do we.
          acquired = true;
          clearTimeout(timer);
          work = fn();
          return await work;
        },
      );
    } catch (e) {
      clearTimeout(timer);
      // Our lock was taken over while fn was still running (or fn itself failed): fn keeps running, so hand the caller
      // its real outcome rather than a bare AbortError nobody catches.
      if (acquired && work) return await work;
      // Only our own wait timing out is recovered; anything else goes to the caller unchanged.
      if (!isAbortError(e) || !controller.signal.aborted) throw e;
      warn(`Supabase auth lock "${name}" was not released within ${acquireTimeout}ms; taking it over to recover.`);
      return await locks.request(name, { mode: 'exclusive', steal: true }, async () => await fn());
    }
  };
}

// The browser's Web Locks, only in a real page (auth-js also uses navigator.locks only when it runs in a browser).
export const browserAuthLock = createRecoveringLock(() =>
  typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.locks
    ? (navigator.locks as unknown as LockManagerLike)
    : undefined,
);
