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
    assert.match(src, /\.\.\.\(data\.check && \{ check: data\.check \}\)(, \.\.\.\(data\.selfTest && \{ selfTest: data\.selfTest \}\))? \}, 30000, 'ready'\)/, 'the callback carries it');
});
