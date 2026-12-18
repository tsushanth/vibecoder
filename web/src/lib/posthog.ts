// PostHog for the SIGNED-IN pages of the web app only (web analytics standard, 2026-12-08). The public pages are counted by Gaugemint
// (lib/analytics.ts) and must never load PostHog. What PostHog adds on top of the first-party events (lib/api.ts -> /api/events/*,
// backend/lib/appEvents.js): who came back (identify by internal user id), exceptions, and failure reasons. Business counts stay in app_events.
//
// Off unless NEXT_PUBLIC_POSTHOG_KEY was set at build time: with no key nothing is imported, loaded or sent.
// Pure where possible (no window access at import time) so node:test can cover it; the browser wiring is components/analytics/PostHogTracker.tsx.

import { COUNTED_PATHS } from './analytics.ts';
import { scrubProps } from './analyticsScrub.ts';
import type { SignupSource } from './signupSource.ts';
import type { CaptureResult, PostHogConfig } from 'posthog-js';

export const POSTHOG_APP = 'vibebuild';
export const POSTHOG_SURFACE = 'app';
export const POSTHOG_DEFAULT_HOST = 'https://us.i.posthog.com';

/** Routes of the signed-in app (src/app/(app)). PostHog may run on these and nowhere else; a new (app) route must be added here (a test checks). */
export const SIGNED_IN_PREFIXES = ['/community', '/dashboard', '/project', '/settings', '/upgrade', '/welcome'] as const;

function segments(path: string): string[] {
  return path.split(/[?#]/)[0].split('/').filter(Boolean);
}

/** Gaugemint allowlist pattern match: `*` is exactly one path segment, a trailing slash does not matter. */
export function matchesPattern(path: string, pattern: string): boolean {
  const p = segments(path);
  const q = segments(pattern);
  return p.length === q.length && q.every((seg, i) => seg === '*' || seg === p[i]);
}

/** True for a page the Gaugemint tag counts (the public allowlist). PostHog never loads there. */
export function isPublicPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string') return false;
  return COUNTED_PATHS.some((pattern) => matchesPattern(pathname, pattern));
}

/** True for a signed-in app route that is not on the public allowlist. */
export function isSignedInPath(pathname: string | null | undefined): boolean {
  if (typeof pathname !== 'string' || isPublicPath(pathname)) return false;
  const first = '/' + (segments(pathname)[0] ?? '');
  return (SIGNED_IN_PREFIXES as readonly string[]).includes(first);
}

export interface PrivacyNav { doNotTrack?: string | null; msDoNotTrack?: string | null; globalPrivacyControl?: boolean }
export interface PrivacyWin { doNotTrack?: string | null }

/** Do Not Track or Global Privacy Control: the same signals the visit counter honours. */
export function privacySignalSent(nav?: PrivacyNav, win?: PrivacyWin): boolean {
  if (nav?.globalPrivacyControl === true) return true;
  return [nav?.doNotTrack, nav?.msDoNotTrack, win?.doNotTrack].some((v) => v === '1' || v === 'yes');
}

/**
 * Only a PostHog PROJECT key (public, write-only, starts with "phc_") may ship in the browser bundle. A personal API key ("phx_") or
 * anything else is refused, so a wrong build arg turns PostHog off instead of publishing a secret's use in every page.
 */
export function isPublicProjectKey(key: string | undefined): key is string {
  return typeof key === 'string' && /^phc_[A-Za-z0-9]{20,80}$/.test(key.trim());
}

/** Whether PostHog may start on this page: a project key, a signed-in route, not a public one, and no privacy signal. */
export function shouldStartPostHog(input: { key: string | undefined; pathname: string | null | undefined; nav?: PrivacyNav; win?: PrivacyWin }): boolean {
  if (!isPublicProjectKey(input.key)) return false;
  if (!isSignedInPath(input.pathname)) return false;
  return !privacySignalSent(input.nav, input.win);
}

// --- what goes to PostHog ---------------------------------------------------------------------------------------------

interface CapturedEvent { properties?: Record<string, unknown>; $set?: Record<string, unknown>; $set_once?: Record<string, unknown> }

/**
 * before_send: removes secrets in addresses from every string of the event, and drops the page title (posthog-js adds document.title
 * to $pageview; a page that ever puts an app's name in its title must not send it).
 */
export function scrubEvent<T extends CapturedEvent | null>(cp: T): T {
  if (!cp) return cp;
  if (cp.properties && 'title' in cp.properties) delete cp.properties.title;
  cp.properties = scrubProps(cp.properties);
  cp.$set = scrubProps(cp.$set);
  cp.$set_once = scrubProps(cp.$set_once);
  return cp;
}

/**
 * The init options. Identified people only, no autocapture, no automatic pageview, no recording, exceptions on.
 * `currentPath` is read when each event is sent: PostHog survives single-page navigation, so an event raised after the person moved to a
 * public page (an exception, say) is dropped there, not sent.
 */
export function buildInitOptions(host: string | undefined, internal: boolean, currentPath: () => string | undefined = () => undefined) {
  return {
    api_host: host || POSTHOG_DEFAULT_HOST,
    person_profiles: 'identified_only' as const,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_performance: false,
    disable_session_recording: true,
    capture_exceptions: true,
    respect_dnt: true,
    // The random id lives in localStorage, not in a cookie (the site's public pages set none).
    persistence: 'localStorage' as const,
    before_send: (cp: CaptureResult | null) => (isSignedInPath(currentPath()) ? scrubEvent(cp) : null),
  } satisfies Partial<PostHogConfig>;
}

/** The first-touch label stored on the person: utm_source, else the referring host, else "direct". undefined when nothing was recorded on this browser. */
export function firstSourceLabel(src: SignupSource | null | undefined): string | undefined {
  if (!src || Object.keys(src).length === 0) return undefined;
  return (src.utm_source || src.referrer_host || 'direct').slice(0, 64);
}

/** Only an internal id may be a distinct id: never an email address or a phone number. */
export function isInternalId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(id);
}

// --- failures: only points the first-party pipeline already records -----------------------------------------------------

/** Closed reason lists. Never free text, never an error message, never user content. */
export const FAILURE_REASONS = {
  // first-party twin: build_failed
  build: ['worker_busy', 'ended_early', 'error', 'unknown'],
  // first-party twin: tweak_failed
  tweak: ['worker_busy', 'error', 'unknown'],
  // first-party twin: export_failed
  export: ['error', 'unknown'],
} as const;
export type FailureFeature = keyof typeof FAILURE_REASONS;

/** `vibebuild_<feature>_failed` with a reason from the closed list (anything else becomes "unknown"). */
export function failureEvent(feature: FailureFeature, reason: string): { name: string; props: { reason: string } } {
  const list = FAILURE_REASONS[feature] as readonly string[];
  return { name: `${POSTHOG_APP}_${feature}_failed`, props: { reason: list.includes(reason) ? reason : 'unknown' } };
}

// --- the client (browser) -----------------------------------------------------------------------------------------------

export interface PostHogLike {
  init(key: string, config: Record<string, unknown>): unknown;
  register(props: Record<string, unknown>): void;
  identify(id: string, set?: Record<string, unknown>, setOnce?: Record<string, unknown>): void;
  capture(event: string, props?: Record<string, unknown>): unknown;
  reset(): void;
}

let client: PostHogLike | null = null;
let starting: Promise<boolean> | null = null;
let identified: string | null = null;

/** Test hook. */
export function _resetPostHogForTests() { client = null; starting = null; identified = null; }

/**
 * Starts PostHog once, if it is allowed on this page. `load` is the dynamic import, so nothing is downloaded unless every condition holds.
 * Returns whether PostHog is running. Never throws.
 */
export function startPostHog(input: {
  key: string | undefined;
  host?: string;
  pathname: string | null | undefined;
  nav?: PrivacyNav;
  win?: PrivacyWin;
  internal: boolean;
  currentPath?: () => string | undefined;
  load: () => Promise<PostHogLike>;
}): Promise<boolean> {
  if (client) return Promise.resolve(true);
  if (!shouldStartPostHog(input)) return Promise.resolve(false);
  if (starting) return starting;
  starting = (async () => {
    try {
      const ph = await input.load();
      ph.init((input.key as string).trim(), buildInitOptions(input.host, input.internal, input.currentPath));
      // Super properties, set once: every later event carries them (standard: app + surface; internal marks staff browsers).
      ph.register({ app: POSTHOG_APP, surface: POSTHOG_SURFACE, internal: input.internal });
      client = ph;
      return true;
    } catch {
      return false;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

/** Identify with the internal user id (once per id) and set the first-touch source when known (set once: it never overwrites). */
export function identifyUser(userId: string | null | undefined, firstSource?: string): void {
  try {
    if (!client || !isInternalId(userId) || identified === userId) return;
    identified = userId;
    client.identify(userId, undefined, firstSource ? { first_source: firstSource } : undefined);
  } catch { /* analytics never breaks a page */ }
}

/** A manual page view for the current route. The address is scrubbed again in before_send. */
export function capturePageview(href: string): void {
  try { client?.capture('$pageview', { $current_url: href }); } catch { /* ignore */ }
}

/** Call at the existing failure points. A no-op when PostHog is not running. */
export function trackFailure(feature: FailureFeature, reason: string): void {
  try {
    if (!client) return;
    const e = failureEvent(feature, reason);
    client.capture(e.name, e.props);
  } catch { /* ignore */ }
}

/** Sign-out: forget the person so the next one on this browser is not merged into them. */
export function resetPostHog(): void {
  try { client?.reset(); } catch { /* ignore */ }
  identified = null;
}
