// Website growth measurement for vibebuild.cc: which languages come, and how far they get. Everything goes to Gaugemint, our own
// cookieless counter (https://guagemint.com); there is no other analytics tool on this site and no consent banner. What is sent:
//
//   - every page view the Gaugemint tag counts carries the browser language as a prop `lang` (the language code only, "pt" for
//     "pt-BR") and the site language as `ui_lang`. The tag is loaded by components/analytics/GaugemintTag.tsx, which sets the
//     `event-lang` / `event-ui_lang` attributes the pageview-props variant of the script turns into props. The path of each
//     page view is the page URL the tag already records.
//   - three milestone events, from the pages where they happen (these screens do not load the tag, so they are sent here with
//     the same request the tag makes): `signup`, `first_project`, `first_build`. Props: `lang`, `ui_lang`, `path` (the path only,
//     never the query string). Each fires once per browser.
//
// Never sent: an account id, an email, a name, a prompt, a query string or a cookie. The server sees the usual request address
// and user agent, as for any page view, and turns them into a daily visitor code.
//
// Who is not counted: Do Not Track and Global Privacy Control (same rule as the Gaugemint script), localhost, automated browsers,
// and any browser that carries the opt-out flag. Internal traffic uses that flag: open any page of the site once with
// `?vb_ignore=1` and the browser is excluded from then on (`?vb_ignore=0` turns it back on). The flag is localStorage
// `plausible_ignore=true`, the very key the Gaugemint script already checks, so page views and events share one switch. No
// cookie, no IP list.
//
// Everything here is best effort: storage can be blocked and the network can fail, and none of it may ever break a page.

export const ANALYTICS_DOMAIN = 'vibebuild.cc';
export const ANALYTICS_ENDPOINT = 'https://guagemint.com/api/event';
/** The pageview-props variant of the tag: page views carry the `event-*` attributes of the script element as props. */
export const GAUGEMINT_SCRIPT_URL = 'https://guagemint.com/js/script.pageview-props.js';

/** localStorage key the Gaugemint script reads; value "true" means this browser is not counted. */
export const OPT_OUT_KEY = 'plausible_ignore';
/** URL parameter that sets (1) or clears (0) the flag. */
export const OPT_OUT_PARAM = 'vb_ignore';

export const GROWTH_EVENTS = ['signup', 'first_project', 'first_build'] as const;
export type GrowthEvent = (typeof GROWTH_EVENTS)[number];

type KV = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

export interface NavLike {
  language?: string;
  languages?: readonly string[];
  doNotTrack?: string | null;
  msDoNotTrack?: string | null;
  globalPrivacyControl?: boolean;
  webdriver?: boolean;
}

/** The language code of a language tag or a list of them (first usable wins): "pt-BR" -> "pt", "zh-Hant-TW" -> "zh", else "unknown". */
export function languageBucket(input: string | readonly string[] | null | undefined): string {
  const list = typeof input === 'string' ? [input] : Array.isArray(input) ? input : [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const code = raw.trim().toLowerCase().split(/[-_]/)[0];
    if (/^[a-z]{2,3}$/.test(code)) return code;
  }
  return 'unknown';
}

const TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;

/** The first browser language as a BCP-47 tag ("pt-BR"), the same shape the Android app sends as `locale`; undefined when there is none. */
export function browserLocale(nav: Pick<NavLike, 'language' | 'languages'> | undefined): string | undefined {
  const list = [...(nav?.languages ?? []), nav?.language];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim().replace(/_/g, '-');
    if (tag.length <= 35 && TAG.test(tag)) return tag;
  }
  return undefined;
}

/** Optional language fields for a request body to the backend (signup / session / project create): `locale` and `uiLanguage`. Old backends ignore them. */
export function requestLocaleFields(nav?: NavLike, uiLanguage?: string): { locale?: string; uiLanguage?: string } {
  const out: { locale?: string; uiLanguage?: string } = {};
  const locale = browserLocale(nav);
  if (locale) out.locale = locale;
  const ui = typeof uiLanguage === 'string' ? uiLanguage.trim() : '';
  if (ui && ui.length <= 35 && TAG.test(ui.replace(/_/g, '-'))) out.uiLanguage = ui;
  return out;
}

/** Browser entry point for [requestLocaleFields]; `{}` outside a browser. */
export function browserRequestLocale(): { locale?: string; uiLanguage?: string } {
  try {
    if (typeof window === 'undefined') return {};
    return requestLocaleFields(window.navigator, document.documentElement.lang);
  } catch {
    return {};
  }
}

// --- the opt-out flag -------------------------------------------------------------------------------------------------

export function isOptedOut(store: KV | null | undefined): boolean {
  try {
    return store?.getItem(OPT_OUT_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Applies `?vb_ignore=1` (set the flag) or `?vb_ignore=0` (clear it) from a query string. Returns what it did. */
export function applyOptOutParam(search: string, store: KV | null | undefined): 'set' | 'cleared' | null {
  try {
    const v = new URLSearchParams(search).get(OPT_OUT_PARAM);
    if (v === null || !store) return null;
    const on = /^(1|true|on|yes)$/i.test(v.trim());
    const off = /^(0|false|off|no)$/i.test(v.trim());
    if (on) { store.setItem(OPT_OUT_KEY, 'true'); return 'set'; }
    if (off) { store.removeItem?.(OPT_OUT_KEY); return 'cleared'; }
    return null;
  } catch {
    return null;
  }
}

/** Call once per page load (the root auth provider does): lets an internal browser switch itself off by visiting any page with the parameter. */
export function applyOptOutFromUrl(): 'set' | 'cleared' | null {
  try {
    if (typeof window === 'undefined') return null;
    return applyOptOutParam(window.location.search, window.localStorage);
  } catch {
    return null;
  }
}

// --- when nothing may be sent -------------------------------------------------------------------------------------------

export interface Env {
  nav?: NavLike;
  hostname: string;
  protocol?: string;
  store?: KV | null;
}

/** Why this browser must not be counted, or null when it may be. Same rules as the Gaugemint script, plus the opt-out flag. */
export function blockedReason(env: Env): string | null {
  const n = env.nav ?? {};
  if (n.globalPrivacyControl === true) return 'global-privacy-control';
  if ([n.doNotTrack, n.msDoNotTrack].some((v) => v === '1' || v === 'yes')) return 'do-not-track';
  if (/^localhost$|^127(\.\d+){3}$|^\[::1?\]$/.test(env.hostname) || env.protocol === 'file:') return 'localhost';
  if (n.webdriver === true) return 'automated-browser';
  if (isOptedOut(env.store)) return 'opt-out-flag';
  return null;
}

// --- events --------------------------------------------------------------------------------------------------------------

export interface EventPayload {
  n: string;
  u: string;
  d: string;
  r: string | null;
  p: Record<string, string>;
}

/** The path of a page address with no query string or fragment ("/signup"). */
export function pathOnly(pathname: string): string {
  const p = pathname.split(/[?#]/)[0] || '/';
  return (p.startsWith('/') ? p : `/${p}`).slice(0, 200);
}

/** The body the Gaugemint event endpoint takes. The address carries the path only, so no token or email in a query string can leave. */
export function buildEvent(
  name: GrowthEvent,
  page: { origin: string; pathname: string; referrer?: string; nav?: NavLike; uiLanguage?: string },
): EventPayload {
  const path = pathOnly(page.pathname);
  return {
    n: name,
    u: `${page.origin}${path}`,
    d: ANALYTICS_DOMAIN,
    r: page.referrer ? page.referrer.split(/[?#]/)[0].slice(0, 500) : null,
    p: {
      lang: languageBucket(page.nav?.languages?.length ? page.nav.languages : page.nav?.language),
      ui_lang: languageBucket(page.uiLanguage),
      path,
    },
  };
}

/** The attributes the Gaugemint tag gets: the domain and the two language props every page view carries. */
export function gaugemintAttributes(nav: NavLike | undefined, uiLanguage: string | undefined): Record<string, string> {
  return {
    'data-domain': ANALYTICS_DOMAIN,
    'event-lang': languageBucket(nav?.languages?.length ? nav.languages : nav?.language),
    'event-ui_lang': languageBucket(uiLanguage),
  };
}

type Post = (url: string, body: string) => unknown;

export interface TrackDeps {
  env: Env;
  page: { origin: string; pathname: string; referrer?: string; uiLanguage?: string };
  post: Post;
  /** Where "already sent" markers live (localStorage); a blocked store means the event may repeat, never that it fails. */
  store?: KV | null;
}

const SENT_PREFIX = 'vb_ev_';

/**
 * Sends one growth event, at most once per browser (`once`, default) and never when the browser is excluded. Returns true when the
 * event left. Never throws.
 */
export function trackGrowthEvent(name: GrowthEvent, deps: TrackDeps, opts: { once?: boolean } = {}): boolean {
  try {
    if (!GROWTH_EVENTS.includes(name)) return false;
    if (blockedReason(deps.env)) return false;
    const once = opts.once !== false;
    const marker = `${SENT_PREFIX}${name}`;
    if (once) {
      try { if (deps.store?.getItem(marker) === '1') return false; } catch { /* blocked storage: may repeat */ }
    }
    const payload = buildEvent(name, { ...deps.page, nav: deps.env.nav });
    deps.post(ANALYTICS_ENDPOINT, JSON.stringify(payload));
    if (once) {
      try { deps.store?.setItem(marker, '1'); } catch { /* ignore */ }
    }
    return true;
  } catch {
    return false;
  }
}

function safeStore(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** Browser entry point: send a growth event for this page. A no-op outside a browser, and for any excluded browser. */
export function track(name: GrowthEvent, opts: { once?: boolean } = {}): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const nav = window.navigator as unknown as NavLike;
    return trackGrowthEvent(
      name,
      {
        env: { nav, hostname: window.location.hostname, protocol: window.location.protocol, store: safeStore() },
        page: { origin: window.location.origin, pathname: window.location.pathname, referrer: document.referrer, uiLanguage: document.documentElement.lang },
        store: safeStore(),
        post: (url, body) => {
          // text/plain keeps it a simple request (no preflight), the same as the tag; keepalive lets it finish while the page moves on.
          fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body, keepalive: true }).catch(() => {});
        },
      },
      opts,
    );
  } catch {
    return false;
  }
}

/**
 * True when a Supabase user was created by this very sign-in: both timestamps are set by the auth server, so no browser clock is
 * involved. Used to count `signup` once for Google sign-ups, where the callback cannot otherwise tell a new account from a return.
 */
export function isFirstSignIn(user: { created_at?: string; last_sign_in_at?: string } | null | undefined, windowMs = 60_000): boolean {
  const a = Date.parse(user?.created_at ?? '');
  const b = Date.parse(user?.last_sign_in_at ?? '');
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(b - a) <= windowMs;
}

// --- the tag ---------------------------------------------------------------------------------------------------------------

interface DocLike {
  getElementById(id: string): unknown;
  createElement(tag: string): { setAttribute(k: string, v: string): void; id: string; src: string; defer: boolean };
  head?: { appendChild(n: unknown): unknown } | null;
  body?: { appendChild(n: unknown): unknown } | null;
}

/**
 * Adds the Gaugemint tag once, with the language attributes, unless this browser is excluded (then nothing loads at all). Returns
 * whether a tag was added. The tag then counts page views (single-page route changes too) as it always did; only the props are new.
 */
export function loadGaugemintTag(doc: DocLike, env: Env, uiLanguage: string | undefined): boolean {
  try {
    if (doc.getElementById('gaugemint')) return false;
    if (blockedReason(env)) return false;
    const el = doc.createElement('script');
    el.id = 'gaugemint';
    el.src = GAUGEMINT_SCRIPT_URL;
    el.defer = true;
    for (const [k, v] of Object.entries(gaugemintAttributes(env.nav, uiLanguage))) el.setAttribute(k, v);
    (doc.body ?? doc.head)?.appendChild(el);
    return true;
  } catch {
    return false;
  }
}

/** Browser entry point for [loadGaugemintTag]. */
export function loadGaugemintTagInBrowser(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return loadGaugemintTag(
      document as unknown as DocLike,
      { nav: window.navigator as unknown as NavLike, hostname: window.location.hostname, protocol: window.location.protocol, store: safeStore() },
      document.documentElement.lang,
    );
  } catch {
    return false;
  }
}
