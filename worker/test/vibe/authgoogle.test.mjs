import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { injectSdk, loadVibeSdk } from '../../lib/vibe.js';
import { usesAuthGoogle, withSdkFlags, withAuthGoogleRules, AUTH_GOOGLE_RULES } from '../../lib/sdkflags.js';
import { installFake } from '../../lib/vibeFake.js';

const sdk = loadVibeSdk();
const page = (js) => ({ 'index.html': `<!DOCTYPE html><html><head><script src="vibe.js"></script><title>t</title></head><body><button id="g">Continue with Google</button><script>${js}</script></body></html>` });

test('both SDK copies are identical', () => {
    assert.equal(fs.readFileSync(new URL('../../assets/vibe.js', import.meta.url), 'utf8'), fs.readFileSync(new URL('../../../platform/sdk/vibe.js', import.meta.url), 'utf8'));
});

test('the Google block is cut when the flag is off, kept when on or when the app already uses it', () => {
    assert.match(sdk, /signInWithGoogle/);
    const off = injectSdk(page('vibe.auth.user()'), { sdk, enabled: true })['vibe.js'];
    assert.doesNotMatch(off, /signInWithGoogle|googleAvailable|BEGIN vibe\.auth\.google/);
    assert.equal(off, withSdkFlags(sdk), 'off = exactly the SDK without both optional blocks');
    assert.ok(off.endsWith('})();\n'));
    const on = injectSdk(page('vibe.auth.user()'), { sdk, enabled: true, authGoogle: true })['vibe.js'];
    assert.match(on, /signInWithGoogle/); assert.doesNotMatch(on, /requestCode/);
    assert.equal(injectSdk(page('vibe.auth.user()'), { sdk, enabled: true, authGoogle: true, authCode: true, maker: true, submit: true, vision: true })['vibe.js'], sdk);
    assert.match(injectSdk(page('if (vibe.auth.googleAvailable) g.onclick = function(){ vibe.auth.signInWithGoogle(); }'), { sdk, enabled: true })['vibe.js'], /signInWithGoogle/, 'a change never takes an app\'s sign-in away');
    assert.equal(usesAuthGoogle({ 'vibe.js': 'vibe.auth.signInWithGoogle' }), false);
    assert.equal(usesAuthGoogle({ 'app.js': 'vibe.auth.googleError' }), true);
});

test('rules: added only when on, and teach the app name, the Google button first and the code fallback', () => {
    assert.equal(withAuthGoogleRules('R', false), 'R');
    const r = withAuthGoogleRules('R', true);
    assert.ok(r.startsWith('R\n') && r.includes(AUTH_GOOGLE_RULES));
    assert.match(AUTH_GOOGLE_RULES, /Sign in to <App name>/);
    assert.match(AUTH_GOOGLE_RULES, /Continue with Google/);
    assert.match(AUTH_GOOGLE_RULES, /vibe\.auth\.googleAvailable/);
    assert.match(AUTH_GOOGLE_RULES, /emailed-code/);
});

// Runs the SDK (flag on) in a sandbox with a given user agent and URL.
function runSdk({ ua = 'Mozilla/5.0 (Linux; Android 14; SM-S901B) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36', href = 'https://app-a.vibebuild.cc/tasks?vibe_login_error=cancelled&x=1#top', top = true, capacitor } = {}) {
    const u = new URL(href);
    const assigned = []; const replaced = [];
    const location = { hostname: u.hostname, protocol: u.protocol, search: u.search, pathname: u.pathname, hash: u.hash, href: u.href, assign: (x) => assigned.push(x) };
    const win = { location, navigator: { userAgent: ua }, history: { replaceState: (a, b, x) => replaced.push(x) }, localStorage: null, Capacitor: capacitor };
    win.window = win; win.self = win; win.top = top ? win : {};
    const ctx = vm.createContext({ ...win, window: win, URL, Promise, setTimeout, clearTimeout, AbortController, fetch: async () => { throw new Error('no network'); } });
    vm.runInContext(withSdkFlags(sdk, { authGoogle: true }), ctx);
    return { vibe: win.vibe, assigned, replaced };
}

test('SDK: googleAvailable is false in Android WebViews, in-app browsers, native shells and iframes', () => {
    assert.equal(runSdk().vibe.auth.googleAvailable, true);
    assert.equal(runSdk({ ua: 'Mozilla/5.0 (Linux; Android 14; SM-S901B; wv) AppleWebKit/537.36 Version/4.0 Chrome/131.0 Mobile Safari/537.36' }).vibe.auth.googleAvailable, false);
    assert.equal(runSdk({ ua: 'Mozilla/5.0 (iPhone) Instagram 300.0' }).vibe.auth.googleAvailable, false);
    assert.equal(runSdk({ ua: 'Mozilla/5.0 [FBAN/FBIOS;FBAV/400.0]' }).vibe.auth.googleAvailable, false);
    assert.equal(runSdk({ top: false }).vibe.auth.googleAvailable, false);
    assert.equal(runSdk({ capacitor: { isNativePlatform: () => true } }).vibe.auth.googleAvailable, false);
});

test('SDK: reads and clears vibe_login_error, and signInWithGoogle goes to start with the current url minus login params', async () => {
    const s = runSdk();
    assert.equal(s.vibe.auth.googleError, 'cancelled');
    assert.equal(s.replaced[0], '/tasks?x=1#top');
    assert.deepEqual({ ...(await s.vibe.auth.signInWithGoogle()) }, { ok: true });
    const go = new URL(s.assigned[0]);
    assert.equal(go.origin + go.pathname, 'https://vibe-proxy.vibebuild.cc/app-a/auth/google/start');
    assert.equal(go.searchParams.get('return'), 'https://app-a.vibebuild.cc/tasks?x=1#top');
    const wv = runSdk({ ua: 'X (Linux; Android 14; K; wv) Y' });
    await assert.rejects(wv.vibe.auth.signInWithGoogle(), { code: 'unsupported' });
    assert.equal(wv.assigned.length, 0);
});

test('the stand-in backend offers the Google calls', async () => {
    const w = { vibe: {} };
    installFake(w);
    assert.equal(w.vibe.auth.googleAvailable, true);
    assert.equal(w.vibe.auth.googleError, null);
    assert.deepEqual(await w.vibe.auth.signInWithGoogle(), { ok: true });
});
