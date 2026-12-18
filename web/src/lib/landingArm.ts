// The landing page's control group. With the language-first flag on, half of the visitors see the language chip set and half see the usual
// chips, decided by a hash of a random id kept in the visitor's own browser (never sent anywhere), so the same visitor stays in the same
// arm on every visit and the arms are comparable. Blocked storage means control: an id that cannot be kept would change every visit.
// Also: one tap report per chip per page view.

import type { LandingArm } from './promptSource.ts';

export const ANON_ID_KEY = 'vb_lf_id';
type KV = Pick<Storage, 'getItem' | 'setItem'>;

/** FNV-1a, 32 bit. Not secret, just even. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Hashed again so the low bit is well mixed whatever the id looks like. */
export const armForId = (id: string): LandingArm => (hash32(`lf:${id}`) % 2 === 0 ? 'chips' : 'control');

const ID_SHAPE = /^[0-9a-f]{16}$/;
const randomId = (): string => {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/** The visitor's arm. `store` and `rand` are injectable for tests. */
export function landingArm(store?: KV | null, rand: () => string = randomId): LandingArm {
  try {
    const kv = store === undefined ? window.localStorage : store;
    if (!kv) return 'control';
    let id = kv.getItem(ANON_ID_KEY);
    if (!id || !ID_SHAPE.test(id)) {
      id = rand().toLowerCase().replace(/[^0-9a-f]/g, '').padEnd(16, '0').slice(0, 16);
      kv.setItem(ANON_ID_KEY, id); // throws when storage is blocked or full: then the visitor is control
    }
    return armForId(id);
  } catch {
    return 'control';
  }
}

/** One report per key per page view: `once('x')` is true the first time and false after. Make a new one per page view. */
export function tapOnce(): (key: string) => boolean {
  const seen = new Set<string>();
  return (key) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}
