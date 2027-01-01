import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { COUNTED_PATHS } from './analytics.ts';
import {
  isPublicPath, isSignedInPath, matchesPattern, shouldStartPostHog, startPostHog, buildInitOptions, scrubEvent, firstSourceLabel,
  isInternalId, isPublicProjectKey, failureEvent, identifyUser, capturePageview, trackFailure, resetPostHog, _resetPostHogForTests, FAILURE_REASONS, SIGNED_IN_PREFIXES,
  type PostHogLike,
} from './posthog.ts';
import { scrubPrivateUrls, scrubProps } from './analyticsScrub.ts';
import { posthogPrivacy, POSTHOG_PRIVACY_TEXT } from './posthogPrivacy.ts';

const KEY = 'phc_testProjectKey0123456789abcdef';
const APP = join(import.meta.dirname, '..', 'app');

function fake() {
  const calls: { fn: string; args: unknown[] }[] = [];
  const ph: PostHogLike = {
    init: (...a) => { calls.push({ fn: 'init', args: a }); },
    register: (...a) => { calls.push({ fn: 'register', args: a }); },
    identify: (...a) => { calls.push({ fn: 'identify', args: a }); },
    capture: (...a) => { calls.push({ fn: 'capture', args: a }); },
    reset: () => { calls.push({ fn: 'reset', args: [] }); },
  };
  let loads = 0;
  return { ph, calls, load: async () => { loads++; return ph; }, loads: () => loads };
}

// ---- the route map, read from the file system so a new page cannot slip through unclassified -------------------------------

function routes(dir: string, prefix = '', group = ''): { path: string; group: string }[] {
  const out: { path: string; group: string }[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const m = /^\((.+)\)$/.exec(e.name);
    const next = m ? prefix : `${prefix}/${/^\[.+\]$/.test(e.name) ? '*' : e.name}`;
    if (existsSync(join(dir, e.name, 'page.tsx'))) out.push({ path: next || '/', group: m ? m[1] : group });
    out.push(...routes(join(dir, e.name), next, m ? m[1] : group));
  }
  return out;
}

// Public pages that are deliberately NOT counted: /connect/callback only redirects, /verify-bot is switched off unless VERIFY_BOT_PAGE=on
// (and counting it would need the privacy list changed first), /admin is ours. The /use-cases pages (2027-01-01) are not counted either until the
// privacy page's list of counted pages names them (Cloudflare Web Analytics in the footer still sees them).
const NOT_COUNTED = new Set(['/connect/callback', '/verify-bot', '/admin', '/use-cases/ai-app-builder', '/use-cases/build-android-app-without-code', '/use-cases/turn-idea-into-app']);

test('public allowlist: every public page of the site is counted, and nothing else is', () => {
  const all = [{ path: '/', group: '' }, ...routes(APP)];
  const publicRoutes = all.filter((r) => r.group !== 'app' && r.group !== 'auth' && !NOT_COUNTED.has(r.path)).map((r) => r.path);
  for (const p of publicRoutes) {
    const sample = p.replace('*', 'example');
    assert.ok(COUNTED_PATHS.some((c) => matchesPattern(sample, c)), `public page ${p} is missing from COUNTED_PATHS`);
  }
  for (const c of COUNTED_PATHS) {
    assert.ok(publicRoutes.some((p) => matchesPattern(p.replace('*', 'example'), c)), `COUNTED_PATHS entry ${c} matches no public page`);
  }
});

test('signed-in and sign-in routes are never on the allowlist', () => {
  for (const p of ['/dashboard', '/project/abc', '/project/new', '/settings', '/upgrade', '/welcome', '/community', '/login', '/signup', '/reset', '/callback', '/admin', '/connect/callback']) {
    assert.equal(isPublicPath(p), false, p);
  }
  assert.equal(isPublicPath('/blog/some-post'), true);
  assert.equal(isPublicPath('/blog/'), true);
  assert.equal(isPublicPath('/'), true);
  assert.equal(isPublicPath('/blog/a/b'), false);
});

test('every route of the signed-in group is in SIGNED_IN_PREFIXES, and none of them is public', () => {
  const dirs = routes(join(APP, '(app)'), '', 'app').map((r) => '/' + r.path.split('/').filter(Boolean)[0]);
  const top = readdirSync(join(APP, '(app)'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => '/' + e.name);
  for (const d of new Set([...dirs, ...top])) assert.ok((SIGNED_IN_PREFIXES as readonly string[]).includes(d), `${d} is a signed-in route but not in SIGNED_IN_PREFIXES`);
  for (const p of SIGNED_IN_PREFIXES) assert.equal(isPublicPath(p), false, p);
});

// ---- PostHog does not start without the key, or on public routes ---------------------------------------------------------------

test('no key: nothing starts and nothing is loaded', async () => {
  for (const key of [undefined, '', '   ']) {
    const f = fake();
    assert.equal(shouldStartPostHog({ key, pathname: '/dashboard' }), false);
    assert.equal(await startPostHog({ key, pathname: '/dashboard', internal: false, load: f.load }), false);
    assert.equal(f.loads(), 0);
    assert.equal(f.calls.length, 0);
  }
  _resetPostHogForTests();
});

test('public pages and sign-in pages: PostHog does not load even with a key', async () => {
  for (const pathname of ['/', '/about', '/faq', '/blog', '/blog/x', '/browse', '/terms', '/privacy', '/sms', '/delete-account', '/connect', '/from-screenshot', '/login', '/signup', '/reset', '/callback', '/admin', '/connect/callback', null, undefined]) {
    const f = fake();
    assert.equal(await startPostHog({ key: KEY, pathname, internal: false, load: f.load }), false, String(pathname));
    assert.equal(f.loads(), 0, String(pathname));
  }
  _resetPostHogForTests();
});

test('Do Not Track and Global Privacy Control keep it off', async () => {
  assert.equal(shouldStartPostHog({ key: KEY, pathname: '/dashboard', nav: { doNotTrack: '1' } }), false);
  assert.equal(shouldStartPostHog({ key: KEY, pathname: '/dashboard', nav: { globalPrivacyControl: true } }), false);
  assert.equal(shouldStartPostHog({ key: KEY, pathname: '/dashboard', win: { doNotTrack: 'yes' } }), false);
  assert.equal(shouldStartPostHog({ key: KEY, pathname: '/dashboard', nav: { doNotTrack: '0' } }), true);
});

test('signed-in route with a key: loads and initialises once, with the standard options', async () => {
  _resetPostHogForTests();
  const f = fake();
  const input = { key: KEY, host: undefined, pathname: '/project/abc', internal: true, currentPath: () => '/project/abc', load: f.load };
  assert.equal(await startPostHog(input), true);
  assert.equal(await startPostHog(input), true);
  assert.equal(f.loads(), 1);
  const inits = f.calls.filter((c) => c.fn === 'init');
  assert.equal(inits.length, 1);
  const cfg = inits[0].args[1] as Record<string, unknown>;
  assert.equal(cfg.person_profiles, 'identified_only');
  assert.equal(cfg.autocapture, false);
  assert.equal(cfg.capture_pageview, false);
  assert.equal(cfg.disable_session_recording, true);
  assert.equal(cfg.capture_exceptions, true);
  assert.equal(cfg.api_host, 'https://us.i.posthog.com');
  assert.deepEqual(f.calls.find((c) => c.fn === 'register')?.args, [{ app: 'vibebuild', surface: 'app', internal: true }]);
  _resetPostHogForTests();
});

test('an event raised after moving to a public page is dropped; one on a signed-in page is scrubbed', () => {
  let path: string | undefined = '/project/abc';
  const opts = buildInitOptions('https://eu.i.posthog.com', false, () => path);
  assert.equal(opts.api_host, 'https://eu.i.posthog.com');
  const sent = opts.before_send({ properties: { $current_url: 'https://vibebuild.cc/connect?tg_id=12345&src=tg', $referrer: 'https://vibebuild.cc/login?redirect=%2Fconnect%3Ftg_id%3D1' }, $set_once: { $initial_current_url: 'https://vibebuild.cc/x#access_token=AAA&refresh_token=BBB' } });
  assert.ok(sent);
  assert.equal(sent.properties?.$current_url, 'https://vibebuild.cc/connect?tg_id=<private>&src=tg');
  assert.equal(sent.properties?.$referrer, 'https://vibebuild.cc/login?redirect=<private>');
  assert.equal(sent.$set_once?.$initial_current_url, 'https://vibebuild.cc/x#access_token=<private>&refresh_token=<private>');
  path = '/about';
  assert.equal(opts.before_send({ properties: {} }), null);
  path = undefined;
  assert.equal(opts.before_send({ properties: {} }), null);
});

test('scrubber: tokens in query and fragment, nested values, untouched strings', () => {
  assert.equal(scrubPrivateUrls('https://vibebuild.cc/dashboard'), 'https://vibebuild.cc/dashboard');
  assert.equal(scrubPrivateUrls('/reset?code=abc123&x=1'), '/reset?code=<private>&x=1');
  assert.equal(scrubPrivateUrls('/settings?checkout=success'), '/settings?checkout=success');
  const deep = scrubProps({ a: { b: [{ c: 'u?token=zzz' }] } });
  assert.deepEqual(deep, { a: { b: [{ c: 'u?token=<private>' }] } });
  assert.equal(scrubProps(undefined), undefined);
  assert.equal(scrubEvent(null), null);
});

test('identify uses an internal id only, never an email or a phone number; first source is set once', async () => {
  _resetPostHogForTests();
  const f = fake();
  await startPostHog({ key: KEY, pathname: '/dashboard', internal: false, load: f.load });
  identifyUser('someone@example.com');
  identifyUser('+14085551212');
  identifyUser(undefined);
  assert.equal(f.calls.filter((c) => c.fn === 'identify').length, 0);
  identifyUser('3f2b8c1e-aaaa-bbbb-cccc-1234567890ab', 'reddit');
  identifyUser('3f2b8c1e-aaaa-bbbb-cccc-1234567890ab', 'reddit'); // once per id
  const ids = f.calls.filter((c) => c.fn === 'identify');
  assert.equal(ids.length, 1);
  assert.deepEqual(ids[0].args, ['3f2b8c1e-aaaa-bbbb-cccc-1234567890ab', undefined, { first_source: 'reddit' }]);
  capturePageview('https://vibebuild.cc/dashboard');
  assert.deepEqual(f.calls.at(-1), { fn: 'capture', args: ['$pageview', { $current_url: 'https://vibebuild.cc/dashboard' }] });
  resetPostHog();
  assert.equal(f.calls.at(-1)?.fn, 'reset');
  assert.equal(isInternalId('a@b.c'), false);
  assert.equal(isInternalId('abc-123'), true);
  _resetPostHogForTests();
});

test('first_source label: utm_source, else referrer host, else direct; nothing recorded gives nothing', () => {
  assert.equal(firstSourceLabel({ utm_source: 'reddit', referrer_host: 'google.com' }), 'reddit');
  assert.equal(firstSourceLabel({ referrer_host: 'google.com', landing_path: '/' }), 'google.com');
  assert.equal(firstSourceLabel({ landing_path: '/' }), 'direct');
  assert.equal(firstSourceLabel({}), undefined);
  assert.equal(firstSourceLabel(null), undefined);
});

test('failure events: <app>_<feature>_failed with a fixed reason, anything else is "unknown"', async () => {
  assert.deepEqual(failureEvent('build', 'worker_busy'), { name: 'vibebuild_build_failed', props: { reason: 'worker_busy' } });
  assert.deepEqual(failureEvent('tweak', 'error'), { name: 'vibebuild_tweak_failed', props: { reason: 'error' } });
  assert.deepEqual(failureEvent('export', 'Error: something with the user prompt in it'), { name: 'vibebuild_export_failed', props: { reason: 'unknown' } });
  for (const list of Object.values(FAILURE_REASONS)) assert.ok(list.every((r) => /^[a-z_]+$/.test(r)));
  _resetPostHogForTests();
  trackFailure('build', 'error'); // not running: no-op, no throw
  const f = fake();
  await startPostHog({ key: KEY, pathname: '/project/new', internal: false, load: f.load });
  trackFailure('build', 'ended_early');
  assert.deepEqual(f.calls.at(-1), { fn: 'capture', args: ['vibebuild_build_failed', { reason: 'ended_early' }] });
  _resetPostHogForTests();
});

test('privacy wording only exists when the key is set, and has no em dash', () => {
  assert.equal(posthogPrivacy(undefined), null);
  assert.equal(posthogPrivacy(''), null);
  assert.equal(posthogPrivacy('  '), null);
  assert.equal(posthogPrivacy(KEY)?.text, POSTHOG_PRIVACY_TEXT);
  assert.match(POSTHOG_PRIVACY_TEXT, /PostHog/);
  assert.doesNotMatch(POSTHOG_PRIVACY_TEXT, /—|–| -- /);
});

test('only a public project key (phc_) starts PostHog or shows the privacy text; a personal key (phx_) never does', async () => {
  for (const bad of [undefined, '', 'k', 'phx_personalKey0123456789abcdef', 'phc_short']) {
    assert.equal(isPublicProjectKey(bad), false, String(bad));
    assert.equal(shouldStartPostHog({ key: bad, pathname: '/dashboard' }), false, String(bad));
    assert.equal(posthogPrivacy(bad), null, String(bad));
    _resetPostHogForTests();
    const f = fake();
    assert.equal(await startPostHog({ key: bad, pathname: '/dashboard', internal: false, load: f.load }), false);
    assert.equal(f.loads(), 0);
  }
  assert.equal(isPublicProjectKey(KEY), true);
  assert.equal(isPublicProjectKey(` ${KEY}\n`), true);
});

test('the page title is never sent (an app name could be in it)', () => {
  const cp = scrubEvent({ properties: { title: 'My bakery orders', $current_url: 'https://vibebuild.cc/project/x?code=abc' } });
  assert.equal('title' in (cp.properties ?? {}), false);
  assert.equal(cp.properties?.$current_url, 'https://vibebuild.cc/project/x?code=<private>');
});

test('an email address anywhere in an event (an exception message, say) is replaced', () => {
  const cp = scrubEvent({ properties: { $exception_list: [{ value: 'No account for maria.lopez+1@example.com.mx' }] } });
  assert.deepEqual(cp.properties?.$exception_list, [{ value: 'No account for <email>' }]);
  assert.equal(scrubPrivateUrls('plain text, no address'), 'plain text, no address');
});
