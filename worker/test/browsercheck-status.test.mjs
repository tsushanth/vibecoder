import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkSummary, fullChecks, runtimeProblems } from '../lib/browsercheck.js';

// What the browser check could do is recorded for the project row (checkSummary), without changing what the check returns.
const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
let hasPuppeteer = true;
try { await import('puppeteer-core'); } catch { hasPuppeteer = false; }
const real = (n, f) => test(n, { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core' }, f);
const page = (body) => `<!DOCTYPE html><html><head><title>t</title></head><body>${body}</body></html>`;

test('no browser on the builder: unavailable, and the check still returns no problems', async () => {
    const status = {};
    assert.deepEqual(await runtimeProblems({ 'index.html': page('<p>x</p>') }, { chrome: '', status }), []);
    assert.deepEqual(status, { browser: 'unavailable', reason: 'no_browser' });
});

test('without a status object the check behaves as before', async () => {
    assert.deepEqual(await runtimeProblems({ 'index.html': page('<p>x</p>') }, { chrome: '' }), []);
});

test('a draft that fails the static checks is not_run', async () => {
    const status = {};
    const r = await fullChecks({ 'other.txt': 'no app here' }, { chrome: '', status });
    assert.equal(r.ok, false);
    assert.deepEqual(status, { browser: 'not_run', reason: 'static_checks' });
});

test('checkSummary: nothing ran gives undefined; a pass with unresolved problems is reported as failed', () => {
    assert.equal(checkSummary({}, []), undefined);
    assert.equal(checkSummary(undefined, undefined), undefined);
    assert.equal(checkSummary({ browser: 'bogus' }, []), undefined);
    assert.deepEqual(checkSummary({ browser: 'passed' }, []), { browser: 'passed', unresolved: 0 });
    assert.deepEqual(checkSummary({ browser: 'passed' }, ['a', 'b']), { browser: 'failed', unresolved: 2 });
    assert.deepEqual(checkSummary({ browser: 'unavailable', reason: 'timeout' }, undefined), { browser: 'unavailable', reason: 'timeout', unresolved: 0 });
});

real('a working page is passed and a throwing page is failed', async () => {
    const ok = {};
    assert.deepEqual(await runtimeProblems({ 'index.html': page('<p>fine</p>') }, { chrome: CHROME, status: ok }), []);
    assert.deepEqual(ok, { browser: 'passed' });
    const bad = {};
    const problems = await runtimeProblems({ 'index.html': page('<script>throw new Error("boom")</script>') }, { chrome: CHROME, status: bad });
    assert.equal(problems.length, 1);
    assert.deepEqual(bad, { browser: 'failed' });
});

test('server.js stores the check of the delivered app and sends it on the ready callback', () => {
    const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    assert.match(src, /status: browser \}\), \{ on: ADMIN_ON/, 'the build check fills the status');
    assert.match(src, /check: checkSummary\(browser, r\.unresolved\)(, \.\.\.\(tested\.report && \{ selfTest: tested\.report \}\))? \}/, 'runDirect returns it');
    assert.match(src, /\.\.\.\(result\.check && \{ check: result\.check \}\)/, 'the result carries it');
    assert.match(src, /\.\.\.\(data\.check && \{ check: data\.check \}\)(, \.\.\.\(data\.selfTest && \{ selfTest: data\.selfTest \}\))? \}, 30000, 'ready'(, \{ requestId \})?\)/, 'the callback carries it');
});

// The 18 Dec French salon opened blank on the real preview: it only drew its screens from vibe.auth.onChange, which never fires for a
// visitor who has not signed in. The check runs signed in (as the maker), so it also opens the app once as a first-time visitor.
const SDK_APP = (script) => ({
    'index.html': `<!DOCTYPE html><html><head><script src="vibe.js"></script></head><body><main id="app" hidden><h1>Salon</h1><button id="out">Sign out</button></main><form id="login" hidden><input type="email"><button>Send sign-in link</button></form><script>${script}</script></body></html>`,
    'vibe.schema.json': '{"version":1,"tables":{"bookings":{"access":"owner","columns":{"day":{"type":"text"}}}}}',
});
real('a page that shows nothing is failed, and so is one that is blank only for a visitor who is not signed in', async () => {
    const { filesForRun, BLANK_ON_LOAD, BLANK_SIGNED_OUT } = await import('../lib/browsercheck.js');
    const blank = await runtimeProblems({ 'index.html': page('<div id="x"></div>') }, { chrome: CHROME });
    assert.equal(blank.length, 1); assert.ok(blank[0].includes(BLANK_ON_LOAD));
    const onlyAfterSignIn = filesForRun(SDK_APP(`vibe.auth.user().then(function (u) { if (u) document.getElementById('app').hidden = false; });
        vibe.auth.onChange(function (u) { document.getElementById(u ? 'app' : 'login').hidden = false; });`), { vibe: true });
    const p1 = await runtimeProblems(onlyAfterSignIn, { chrome: CHROME });
    assert.equal(p1.length, 1); assert.ok(p1[0].includes(BLANK_SIGNED_OUT));
    const good = filesForRun(SDK_APP(`function show(u) { document.getElementById('app').hidden = !u; document.getElementById('login').hidden = !!u; }
        vibe.auth.user().then(show); vibe.auth.onChange(show);`), { vibe: true });
    assert.deepEqual(await runtimeProblems(good, { chrome: CHROME }), []);
});

// 18 Dec bench: a Turkish cafe menu (one inbox table for orders) opened on a Google/email sign-in screen, so a customer never saw the menu.
// An app whose tables are all meant for visitors must open on the app; the same wall in front of owner tables stays allowed.
real('an app with only visitor tables that opens on a sign-in screen is failed; one with owner tables is not', async () => {
    const { filesForRun, SIGNIN_WALL } = await import('../lib/browsercheck.js');
    const was = process.env.INBOX_ENABLED; process.env.INBOX_ENABLED = 'true'; // the schema reaches the check only with the level on
    try {
    const wall = `function show(u) { document.getElementById('app').hidden = !u; document.getElementById('login').hidden = !!u; }
        vibe.auth.user().then(show); vibe.auth.onChange(show);`;
    const inboxApp = { ...SDK_APP(wall), 'vibe.schema.json': '{"version":1,"tables":{"orders":{"access":"inbox","columns":{"item":{"type":"text"}}}}}' };
    const p = await runtimeProblems(filesForRun(inboxApp, { vibe: true }), { chrome: CHROME });
    assert.equal(p.length, 1); assert.ok(p[0].includes(SIGNIN_WALL));
    assert.deepEqual(await runtimeProblems(filesForRun(SDK_APP(wall), { vibe: true }), { chrome: CHROME }), []);
    const open = `document.getElementById('app').hidden = false; document.getElementById('app').insertAdjacentHTML('beforeend', '<p>' + 'Espresso 40 TL. '.repeat(40) + '</p>');`;
    assert.deepEqual(await runtimeProblems(filesForRun({ ...inboxApp, 'index.html': SDK_APP(open)['index.html'] }, { vibe: true }), { chrome: CHROME }), []);
    } finally { if (was === undefined) delete process.env.INBOX_ENABLED; else process.env.INBOX_ENABLED = was; }
});

test('reference picture notices carry only a known reason even if no browser ran', () => {
    assert.deepEqual(checkSummary({ picture: 'not_sent' }), { picture: 'not_sent' });
    assert.deepEqual(checkSummary({ browser: 'passed', picture: 'sent' }), { browser: 'passed', unresolved: 0 });
    assert.equal(checkSummary({ picture: 'private contents' }), undefined);
    assert.deepEqual(checkSummary({ browser: 'failed', picture: 'image_too_large' }, ['x']),
        { browser: 'failed', unresolved: 1, picture: 'image_too_large' });
});
