import test from 'node:test';
import assert from 'node:assert/strict';
import {
  languageBucket, browserLocale, requestLocaleFields, applyOptOutParam, isOptedOut, blockedReason, buildEvent, pathOnly,
  trackGrowthEvent, isFirstSignIn, loadGaugemintTag, gaugemintAttributes, OPT_OUT_KEY, ANALYTICS_ENDPOINT, GAUGEMINT_SCRIPT_URL,
} from './analytics.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
};
const env = (over: Record<string, unknown> = {}) => ({ nav: { language: 'pt-BR', languages: ['pt-BR', 'en'] }, hostname: 'vibebuild.cc', protocol: 'https:', store: mem(), ...over });
const page = { origin: 'https://vibebuild.cc', pathname: '/signup', referrer: 'https://www.google.com/search?q=x', uiLanguage: 'pt' };

test('language bucket is the language code only', () => {
  assert.equal(languageBucket('pt-BR'), 'pt');
  assert.equal(languageBucket('zh-Hant-TW'), 'zh');
  assert.equal(languageBucket('en_US'), 'en');
  assert.equal(languageBucket(['', 'AR-EG', 'en']), 'ar');
  assert.equal(languageBucket(undefined), 'unknown');
  assert.equal(languageBucket('x'), 'unknown');
  assert.equal(languageBucket('<script>'), 'unknown');
});

test('browser locale is a BCP-47 tag, or nothing', () => {
  assert.equal(browserLocale({ language: 'pt-BR', languages: ['pt-BR'] }), 'pt-BR');
  assert.equal(browserLocale({ language: 'en_US' }), 'en-US');
  assert.equal(browserLocale({ language: 'zh-Hant-TW' }), 'zh-Hant-TW');
  assert.equal(browserLocale({ language: 'not a locale' }), undefined);
  assert.equal(browserLocale({ language: 'a'.repeat(50) }), undefined);
  assert.equal(browserLocale(undefined), undefined);
});

test('request fields carry only what is valid, so an old backend body is unchanged when nothing is known', () => {
  assert.deepEqual(requestLocaleFields({ language: 'ru-RU' }, 'ru'), { locale: 'ru-RU', uiLanguage: 'ru' });
  assert.deepEqual(requestLocaleFields({ language: 'ru-RU' }, ''), { locale: 'ru-RU' });
  assert.deepEqual(requestLocaleFields(undefined, undefined), {});
});

test('opt-out flag: set and cleared from the URL, stored under the key the Gaugemint script reads', () => {
  const s = mem();
  assert.equal(isOptedOut(s), false);
  assert.equal(applyOptOutParam('?vb_ignore=1', s), 'set');
  assert.equal(s.m.get(OPT_OUT_KEY), 'true');
  assert.equal(isOptedOut(s), true);
  assert.equal(applyOptOutParam('?x=1', s), null);
  assert.equal(isOptedOut(s), true);
  assert.equal(applyOptOutParam('?vb_ignore=0', s), 'cleared');
  assert.equal(isOptedOut(s), false);
  assert.equal(applyOptOutParam('?vb_ignore=maybe', s), null);
});

test('a blocked or throwing store never throws', () => {
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(isOptedOut(bad), false);
  assert.equal(applyOptOutParam('?vb_ignore=1', bad), null);
});

test('who is not counted: Do Not Track, Global Privacy Control, localhost, automated browsers, the opt-out flag', () => {
  assert.equal(blockedReason(env()), null);
  assert.equal(blockedReason(env({ nav: { doNotTrack: '1' } })), 'do-not-track');
  assert.equal(blockedReason(env({ nav: { doNotTrack: 'yes' } })), 'do-not-track');
  assert.equal(blockedReason(env({ nav: { doNotTrack: '0' } })), null);
  assert.equal(blockedReason(env({ nav: { globalPrivacyControl: true } })), 'global-privacy-control');
  assert.equal(blockedReason(env({ hostname: 'localhost' })), 'localhost');
  assert.equal(blockedReason(env({ hostname: '127.0.0.1' })), 'localhost');
  assert.equal(blockedReason(env({ nav: { webdriver: true } })), 'automated-browser');
  const s = mem(); s.setItem(OPT_OUT_KEY, 'true');
  assert.equal(blockedReason(env({ store: s })), 'opt-out-flag');
});

test('an event carries the language code, the site language and the path only: no query string, no ids', () => {
  const e = buildEvent('signup', { ...page, pathname: '/signup?email=a@b.c&token=zzz#x', nav: { language: 'pt-BR', languages: ['pt-BR', 'en'] } });
  assert.deepEqual(e, {
    n: 'signup', u: 'https://vibebuild.cc/signup', d: 'vibebuild.cc', r: 'https://www.google.com/search',
    p: { lang: 'pt', ui_lang: 'pt', path: '/signup' },
  });
  assert.equal(JSON.stringify(e).includes('token'), false);
  assert.equal(JSON.stringify(e).includes('@'), false);
  assert.equal(pathOnly('project/new?x=1'), '/project/new');
});

test('the tag attributes put the language on every page view', () => {
  assert.deepEqual(gaugemintAttributes({ language: 'ar-EG', languages: ['ar-EG'] }, 'ar'), { 'data-domain': 'vibebuild.cc', 'event-lang': 'ar', 'event-ui_lang': 'ar' });
  assert.deepEqual(gaugemintAttributes(undefined, undefined), { 'data-domain': 'vibebuild.cc', 'event-lang': 'unknown', 'event-ui_lang': 'unknown' });
});

test('trackGrowthEvent posts one event and only once per browser', () => {
  const posts: Array<[string, string]> = [];
  const store = mem();
  const deps = { env: env({ store }), page, store, post: (u: string, b: string) => { posts.push([u, b]); } };
  assert.equal(trackGrowthEvent('first_build', deps), true);
  assert.equal(trackGrowthEvent('first_build', deps), false);
  assert.equal(trackGrowthEvent('first_project', deps), true);
  assert.equal(posts.length, 2);
  assert.equal(posts[0][0], ANALYTICS_ENDPOINT);
  assert.equal(JSON.parse(posts[0][1]).n, 'first_build');
});

test('an excluded browser sends nothing and is not marked as sent', () => {
  const posts: unknown[] = [];
  const store = mem(); store.setItem(OPT_OUT_KEY, 'true');
  const deps = { env: env({ store }), page, store, post: (...a: unknown[]) => { posts.push(a); } };
  assert.equal(trackGrowthEvent('signup', deps), false);
  assert.equal(posts.length, 0);
  assert.equal(store.m.has('vb_ev_signup'), false);
  const dnt = { ...deps, env: env({ nav: { doNotTrack: '1' } }) };
  assert.equal(trackGrowthEvent('signup', dnt), false);
});

test('a failing network call or an unknown event name never throws', () => {
  const deps = { env: env(), page, store: mem(), post: () => { throw new Error('offline'); } };
  assert.equal(trackGrowthEvent('signup', deps), false);
  assert.equal(trackGrowthEvent('nope' as never, { ...deps, post: () => {} }), false);
});

test('the Gaugemint tag is added once, with the language attributes, and not for an excluded browser', () => {
  const made: Array<Record<string, unknown>> = [];
  let existing: unknown = null;
  const body = { appendChild: (n: unknown) => { existing = n; } };
  const doc = {
    getElementById: () => existing,
    createElement: () => { const el: Record<string, unknown> & { setAttribute(k: string, v: string): void } = { id: '', src: '', defer: false, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { (this.attrs as Record<string, string>)[k] = v; } }; made.push(el); return el as never; },
    body,
  };
  assert.equal(loadGaugemintTag(doc, env(), 'pt'), true);
  assert.equal(made[0].src, GAUGEMINT_SCRIPT_URL);
  assert.deepEqual(made[0].attrs, { 'data-domain': 'vibebuild.cc', 'event-lang': 'pt', 'event-ui_lang': 'pt' });
  assert.equal(loadGaugemintTag(doc, env(), 'pt'), false); // already there
  existing = null;
  const s = mem(); s.setItem(OPT_OUT_KEY, 'true');
  assert.equal(loadGaugemintTag(doc, env({ store: s }), 'pt'), false);
  assert.equal(made.length, 1);
});

test('a first sign-in is told by the auth server timestamps alone', () => {
  assert.equal(isFirstSignIn({ created_at: '2026-11-28T10:00:00.100Z', last_sign_in_at: '2026-11-28T10:00:00.900Z' }), true);
  assert.equal(isFirstSignIn({ created_at: '2026-10-01T10:00:00Z', last_sign_in_at: '2026-11-28T10:00:00Z' }), false);
  assert.equal(isFirstSignIn({ created_at: '2026-11-28T10:00:00Z' }), false);
  assert.equal(isFirstSignIn(null), false);
});
