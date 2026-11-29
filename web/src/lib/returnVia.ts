// A creator who follows a tracked one-way update link arrives with ?vb_via=<campaign>. The campaign is kept for 30 minutes in this
// tab and sent as the x-vb-via header on the app's own API calls, so the server can mark that day's app_open as "returned via".
// Only the campaign names the server knows are accepted (anything else is ignored), nothing is sent when there was no such link, and
// every storage access is guarded.

export const VIA_PARAM = 'vb_via';
export const VIA_HEADER = 'x-vb-via';
export const VIA_KEY = 'vb_via';
export const VIA_TTL_MS = 30 * 60 * 1000;
export const KNOWN_CAMPAIGNS = ['lapsed_visits', 'lapsed_edit'] as const;

type KV = Pick<Storage, 'getItem' | 'setItem'>;

const known = (v: unknown): v is (typeof KNOWN_CAMPAIGNS)[number] => typeof v === 'string' && (KNOWN_CAMPAIGNS as readonly string[]).includes(v);

/** Reads the campaign from the address (and remembers it), or from what was remembered. Null when none or expired. */
export function currentVia(search: string, store: KV | null, now: number = Date.now()): string | null {
  try {
    const fromUrl = new URLSearchParams(search).get(VIA_PARAM);
    if (known(fromUrl)) {
      try { store?.setItem(VIA_KEY, JSON.stringify({ c: fromUrl, t: now })); } catch { /* blocked: the address still counts this time */ }
      return fromUrl;
    }
    const raw = store?.getItem(VIA_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { c?: unknown; t?: unknown };
    return known(saved.c) && typeof saved.t === 'number' && now - saved.t < VIA_TTL_MS ? saved.c : null;
  } catch {
    return null;
  }
}

/** {} or { 'x-vb-via': campaign } for the browser this runs in. */
export function viaHeaders(): Record<string, string> {
  try {
    if (typeof window === 'undefined') return {};
    let store: KV | null = null;
    try { store = window.sessionStorage; } catch { /* blocked */ }
    const via = currentVia(window.location.search, store);
    return via ? { [VIA_HEADER]: via } : {};
  } catch {
    return {};
  }
}
