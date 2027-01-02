// Website growth measurement for vibebuild.cc: which languages come to the public pages. Everything goes to Gaugemint, our own
// cookieless counter (https://guagemint.com; the spelling is deliberate, see docs/growth-client-measurement.md); there is no other
// analytics tool on this site and no consent banner.
//
// What this adds: every page view the Gaugemint tag counts carries two props, `lang` (the browser language, the language code
// only: "pt" for "pt-BR") and `ui_lang` (the site language). The tag is loaded by components/analytics/GaugemintTag.tsx, which sets
// the `event-lang` / `event-ui_lang` attributes the pageview-props variant of the script turns into props. Both are read once when
// the tag loads; a language switch reloads the page (the site language is a cookie read on the server), so the tag is set again.
//
// Where it counts: only the public pages, by an allowlist on the tag (`data-include`). The tag survives single-page navigation, so
// without the allowlist it kept reporting signed-in routes such as /project/<id> after a visitor moved from the home page into
// the app. Pages outside the list send nothing at all.
//
// Who is not counted: Do Not Track and Global Privacy Control, localhost, automated browsers, and any browser that carries the
// opt-out flag. Internal traffic uses that flag: open any page of the site once with `?vb_ignore=1` and the browser is excluded
// from then on (`?vb_ignore=0` turns it back on); the parameter is removed from the address bar once applied. The flag is
// localStorage `plausible_ignore=true`, the key the Gaugemint script itself checks. No cookie, no IP list. (Writing that one key
// is a localStorage write the visitor did not ask for; it exists only in browsers that opened the link on purpose.)
//
// Everything here is best effort: storage can be blocked and none of it may ever break a page.

export const ANALYTICS_DOMAIN = 'vibebuild.cc';
/** The pageview-props + exclusions variant of the tag: page views carry the `event-*` attributes as props; `data-include` limits the pages. */
export const GAUGEMINT_SCRIPT_URL = 'https://guagemint.com/js/script.pageview-props.exclusions.js';
/** The public pages that are counted (Gaugemint pattern syntax: `*` is one path segment). Everything else, signed-in routes included, is not. */
export const COUNTED_PATHS = ['/', '/about', '/faq', '/blog', '/blog/*', '/browse', '/terms', '/privacy', '/sms', '/delete-account', '/connect', '/from-screenshot', '/use-cases/*'] as const;

/** localStorage key the Gaugemint script reads; value "true" means this browser is not counted. */
export const OPT_OUT_KEY = 'plausible_ignore';
/** URL parameter that sets (1) or clears (0) the flag. */
export const OPT_OUT_PARAM = 'vb_ignore';

type KV = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

export interface NavLike {
  language?: string;
  languages?: readonly string[];
  doNotTrack?: string | null;
  msDoNotTrack?: string | null;
  globalPrivacyControl?: boolean;
  webdriver?: boolean;
}

/** Window-level switches the Gaugemint script also honours (older browsers set window.doNotTrack; test runners set the others). */
export interface WinLike {
  doNotTrack?: string | null;
  Cypress?: unknown;
  _phantom?: unknown;
  __nightmare?: unknown;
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

// language[-Script][-REGION] only: the shape the backend accepts. Variants and extensions (-u-, -x-) are not language settings worth aggregating.
const TAG = /^[A-Za-z]{2,3}(-[A-Za-z]{4})?(-([A-Za-z]{2}|\d{3}))?$/;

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

/** The address with the opt-out parameter removed (path, other parameters and fragment kept). */
export function withoutOptOutParam(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  params.delete(OPT_OUT_PARAM);
  const q = params.toString();
  return `${pathname}${q ? `?${q}` : ''}${hash}`;
}

/**
 * Call once per page load (the root auth provider does): lets an internal browser switch itself off by visiting any page with the
 * parameter. Once applied the parameter is removed from the address bar, so the link is not shared or bookmarked with it.
 */
export function applyOptOutFromUrl(): 'set' | 'cleared' | null {
  try {
    if (typeof window === 'undefined') return null;
    const done = applyOptOutParam(window.location.search, window.localStorage);
    if (done) window.history.replaceState(window.history.state, '', withoutOptOutParam(window.location.pathname, window.location.search, window.location.hash));
    return done;
  } catch {
    return null;
  }
}

// --- when nothing may be sent -------------------------------------------------------------------------------------------

export interface Env {
  nav?: NavLike;
  win?: WinLike;
  hostname: string;
  protocol?: string;
  store?: KV | null;
}

/** Why this browser must not be counted, or null when it may be. Same rules as the Gaugemint script, plus the opt-out flag. */
export function blockedReason(env: Env): string | null {
  const n = env.nav ?? {};
  const w = env.win ?? {};
  if (n.globalPrivacyControl === true) return 'global-privacy-control';
  if ([n.doNotTrack, n.msDoNotTrack, w.doNotTrack].some((v) => v === '1' || v === 'yes')) return 'do-not-track';
  if (/^localhost$|^127(\.\d+){3}$|^\[::1?\]$/.test(env.hostname) || env.protocol === 'file:') return 'localhost';
  if (n.webdriver === true || w.Cypress || w._phantom || w.__nightmare) return 'automated-browser';
  if (isOptedOut(env.store)) return 'opt-out-flag';
  return null;
}

// --- the tag ---------------------------------------------------------------------------------------------------------------

/** The attributes the Gaugemint tag gets: the domain, the pages that are counted, and the two language props every page view carries. */
export function gaugemintAttributes(nav: NavLike | undefined, uiLanguage: string | undefined): Record<string, string> {
  return {
    'data-domain': ANALYTICS_DOMAIN,
    'data-include': COUNTED_PATHS.join(','),
    'event-lang': languageBucket(nav?.languages?.length ? nav.languages : nav?.language),
    'event-ui_lang': languageBucket(uiLanguage),
  };
}

interface DocLike {
  getElementById(id: string): unknown;
  createElement(tag: string): { setAttribute(k: string, v: string): void; id: string; src: string; defer: boolean };
  head?: { appendChild(n: unknown): unknown } | null;
  body?: { appendChild(n: unknown): unknown } | null;
}

/**
 * Adds the Gaugemint tag once, with the language attributes, unless this browser is excluded (then nothing loads at all). Returns
 * whether a tag was added. The tag then counts page views of the public pages (single-page route changes too).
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

function safeStore(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** Browser entry point for [loadGaugemintTag]. */
export function loadGaugemintTagInBrowser(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return loadGaugemintTag(
      document as unknown as DocLike,
      { nav: window.navigator as unknown as NavLike, win: window as unknown as WinLike, hostname: window.location.hostname, protocol: window.location.protocol, store: safeStore() },
      document.documentElement.lang,
    );
  } catch {
    return false;
  }
}
