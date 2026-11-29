// A stand-in browser for hook tests that need no DOM: recording localStorage / sessionStorage, a recording analytics function, recorded
// network attempts, and a React dispatcher in which useSyncExternalStore behaves as it does on the client (it calls getSnapshot).
import React from 'react';

export interface Recorder {
  local: Map<string, string>;
  session: Map<string, string>;
  /** every storage call made, as "<store>.<method>:<key>" */
  storageCalls: string[];
  /** every analytics (plausible) call: [event name, props] */
  analytics: Array<[string, unknown]>;
  /** every network attempt (fetch, sendBeacon, XMLHttpRequest, WebSocket) */
  network: string[];
  restore: () => void;
}

const storage = (name: string, backing: Map<string, string>, calls: string[]) => ({
  getItem: (k: string) => { calls.push(`${name}.getItem:${k}`); return backing.has(k) ? backing.get(k)! : null; },
  setItem: (k: string, v: string) => { calls.push(`${name}.setItem:${k}`); backing.set(k, String(v)); },
  removeItem: (k: string) => { calls.push(`${name}.removeItem:${k}`); backing.delete(k); },
  clear: () => { calls.push(`${name}.clear`); backing.clear(); },
  key: () => null,
  get length() { return backing.size; },
});

/** Installs the fake browser on globalThis (window, navigator.languages, crypto is the real one) until restore() is called. */
export function installBrowser(languages: string[]): Recorder {
  const g = globalThis as Record<string, unknown>;
  const saved: Array<[string, PropertyDescriptor | undefined]> = ['window', 'navigator', 'fetch', 'XMLHttpRequest', 'WebSocket'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const rec: Recorder = { local: new Map(), session: new Map(), storageCalls: [], analytics: [], network: [], restore: () => {} };
  const win = {
    localStorage: storage('local', rec.local, rec.storageCalls),
    sessionStorage: storage('session', rec.session, rec.storageCalls),
    plausible: (name: string, o?: unknown) => { rec.analytics.push([name, o]); },
  };
  const define = (k: string, value: unknown) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  define('window', win);
  define('navigator', { languages, language: languages[0], sendBeacon: (u: string) => { rec.network.push(`beacon ${u}`); return true; } });
  define('fetch', async (u: unknown) => { rec.network.push(`fetch ${String(u)}`); throw new Error('offline'); });
  define('XMLHttpRequest', class { constructor() { rec.network.push('xhr'); } });
  define('WebSocket', class { constructor() { rec.network.push('websocket'); } });
  void g;
  rec.restore = () => {
    for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete g[k]; }
  };
  return rec;
}

/** Calls a hook-using function as a client render would: useSyncExternalStore returns getSnapshot() (the server snapshot is never used). */
export function callAsClient<T>(fn: () => T): T {
  const internals = (React as unknown as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const prev = internals.H;
  internals.H = { useSyncExternalStore: (_sub: unknown, get: () => unknown) => get() };
  try { return fn(); } finally { internals.H = prev; }
}
