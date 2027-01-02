import test from 'node:test';
import assert from 'node:assert/strict';
import {
  languageBucket, browserLocale, requestLocaleFields, applyOptOutParam, withoutOptOutParam, isOptedOut, blockedReason,
  loadGaugemintTag, gaugemintAttributes, OPT_OUT_KEY, GAUGEMINT_SCRIPT_URL, COUNTED_PATHS,
} from './analytics.ts';
import { SECURITY_HEADERS } from './securityHeaders.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
};
const env = (over: Record<string, unknown> = {}) => ({ nav: { language: 'pt-BR', languages: ['pt-BR', 'en'] }, win: {}, hostname: 'vibebuild.cc', protocol: 'https:', store: mem(), ...over });

test('language bucket is the language code only', () => {
  assert.equal(languageBucket('pt-BR'), 'pt');
  assert.equal(languageBucket('zh-Hant-TW'), 'zh');
  assert.equal(languageBucket('en_US'), 'en');
  assert.equal(languageBucket(['', 'AR-EG', 'en']), 'ar');
  assert.equal(languageBucket(undefined), 'unknown');
  assert.equal(languageBucket('x'), 'unknown');
  assert.equal(languageBucket('<script>'), 'unknown');
});

test('browser locale is language[-Script][-REGION] only, the shape the backend accepts', () => {
  assert.equal(browserLocale({ language: 'pt-BR', languages: ['pt-BR'] }), 'pt-BR');
  assert.equal(browserLocale({ language: 'en_US' }), 'en-US');
  assert.equal(browserLocale({ language: 'zh-Hant-TW' }), 'zh-Hant-TW');
  assert.equal(browserLocale({ language: 'es-419' }), 'es-419');
  // extensions and variants are not accepted by the backend, so they are not sent (the next valid language is used instead)
  assert.equal(browserLocale({ language: 'en-US-u-fw-mon-mu-celsius' }), undefined);
  assert.equal(browserLocale({ language: 'ca-ES-valencia' }), undefined);
  assert.equal(browserLocale({ language: 'de-DE-1996', languages: ['de-DE-1996', 'de-DE'] }), 'de-DE');
  assert.equal(browserLocale({ language: 'not a locale' }), undefined);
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
  assert.equal(applyOptOutParam('?vb_ignore=0', s), 'cleared');
  assert.equal(isOptedOut(s), false);
  assert.equal(applyOptOutParam('?vb_ignore=maybe', s), null);
});

test('the opt-out parameter is removed from the address once applied, nothing else is', () => {
  assert.equal(withoutOptOutParam('/about', '?vb_ignore=1', ''), '/about');
  assert.equal(withoutOptOutParam('/blog/x', '?utm_source=a&vb_ignore=1', '#top'), '/blog/x?utm_source=a#top');
  assert.equal(withoutOptOutParam('/', '', ''), '/');
});

test('a blocked or throwing store never throws', () => {
  const bad = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(isOptedOut(bad), false);
  assert.equal(applyOptOutParam('?vb_ignore=1', bad), null);
});

test('who is not counted: Do Not Track (navigator and window), Global Privacy Control, localhost, automated browsers, the opt-out flag', () => {
  assert.equal(blockedReason(env()), null);
  assert.equal(blockedReason(env({ nav: { doNotTrack: '1' } })), 'do-not-track');
  assert.equal(blockedReason(env({ nav: { msDoNotTrack: '1' } })), 'do-not-track');
  assert.equal(blockedReason(env({ win: { doNotTrack: 'yes' } })), 'do-not-track');
  assert.equal(blockedReason(env({ nav: { doNotTrack: '0' } })), null);
  assert.equal(blockedReason(env({ nav: { globalPrivacyControl: true } })), 'global-privacy-control');
  assert.equal(blockedReason(env({ hostname: 'localhost' })), 'localhost');
  assert.equal(blockedReason(env({ hostname: '127.0.0.1' })), 'localhost');
  assert.equal(blockedReason(env({ nav: { webdriver: true } })), 'automated-browser');
  for (const k of ['Cypress', '_phantom', '__nightmare']) assert.equal(blockedReason(env({ win: { [k]: {} } })), 'automated-browser', k);
  const s = mem(); s.setItem(OPT_OUT_KEY, 'true');
  assert.equal(blockedReason(env({ store: s })), 'opt-out-flag');
});

test('every page view carries the browser language and the site language as props', () => {
  assert.deepEqual(gaugemintAttributes({ language: 'ar-EG', languages: ['ar-EG'] }, 'ar'), {
    'data-domain': 'vibebuild.cc', 'data-include': COUNTED_PATHS.join(','), 'event-lang': 'ar', 'event-ui_lang': 'ar',
  });
  const a = gaugemintAttributes(undefined, undefined);
  assert.equal(a['event-lang'], 'unknown');
  assert.equal(a['event-ui_lang'], 'unknown');
  // the props are the language code only, never a region or a full tag
  assert.equal(gaugemintAttributes({ language: 'pt-BR', languages: ['pt-BR', 'en'] }, 'zh-TW')['event-lang'], 'pt');
  assert.equal(gaugemintAttributes({ language: 'pt-BR', languages: ['pt-BR', 'en'] }, 'zh-TW')['event-ui_lang'], 'zh');
});

// Copy of the path matcher inside the Gaugemint tracker (lib/tracker-script.js, `mt`), so this test states what data-include means.
const gaugemintMatch = (pattern: string, path: string) => !!path.match(new RegExp('^' + pattern.trim().replace(/\*\*/g, '.*').replace(/([^\.])\*/g, '$1[^\\s/]*') + '/?$'));
const counted = (path: string) => COUNTED_PATHS.some((g) => gaugemintMatch(g, path));

test('only public pages are counted: signed-in routes, auth pages and the callback send nothing', () => {
  for (const p of ['/', '/about', '/faq', '/blog', '/blog/some-post', '/browse', '/terms', '/privacy', '/sms', '/delete-account', '/connect', '/from-screenshot', '/use-cases/ai-app-builder', '/use-cases/turn-idea-into-app']) assert.equal(counted(p), true, p);
  for (const p of ['/project/3f0c1d2e-aaaa-bbbb-cccc-1234567890ab', '/project/new', '/dashboard', '/settings', '/community', '/callback', '/signup', '/login', '/welcome', '/admin', '/upgrade', '/api/x']) assert.equal(counted(p), false, p);
});

test('the Gaugemint tag is added once, with the language attributes and the page list, and not for an excluded browser', () => {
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
  assert.match(String(made[0].src), /pageview-props\.exclusions\.js$/);
  assert.deepEqual(made[0].attrs, { 'data-domain': 'vibebuild.cc', 'data-include': COUNTED_PATHS.join(','), 'event-lang': 'pt', 'event-ui_lang': 'pt' });
  assert.equal(loadGaugemintTag(doc, env(), 'pt'), false); // already there
  existing = null;
  const s = mem(); s.setItem(OPT_OUT_KEY, 'true');
  assert.equal(loadGaugemintTag(doc, env({ store: s }), 'pt'), false);
  assert.equal(made.length, 1);
});

test('pages send the origin only as the referrer', () => {
  assert.deepEqual(SECURITY_HEADERS, [{ key: 'Referrer-Policy', value: 'strict-origin' }]);
});
