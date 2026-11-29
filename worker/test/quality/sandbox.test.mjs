// The in-browser request layer of the check, the requirement checklist's false-result cases, its overall time limit, and the
// "check unavailable" state of the browser check. Fake-browser tests run everywhere; real-browser tests need Chrome and puppeteer-core.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { serveFromMemory, CHECK_ORIGIN, runtimeCheck, fullChecks } from '../../lib/browsercheck.js';
import { extractRequirements, runRequirementChecks } from '../../lib/requirements.js';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
delete process.env.CHROME_PATH; // the tests below say which browser they use; a developer's shell setting must not change them
let puppeteer = null;
try { puppeteer = (await import('puppeteer-core')).default; } catch { /* not installed */ }
const real = (n, f) => test(n, { skip: CHROME && puppeteer ? false : 'needs Chrome and puppeteer-core installed' }, f);
const page = (body, head = '') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title>${head}</head><body>${body}<!--${'x'.repeat(200)}--></body></html>`;

// ---- the request layer (a second barrier behind the dead proxy): answered from memory or refused, nothing passes through
const fakePage = () => { const p = { handler: null, intercepting: false, async setRequestInterception(v) { p.intercepting = v; }, on(ev, fn) { if (ev === 'request') p.handler = fn; } }; return p; };
const fakeReq = (url) => { const r = { calls: [], url: () => url, continue() { r.calls.push(['continue']); }, abort(why) { r.calls.push(['abort', why]); return Promise.resolve(); }, respond(o) { r.calls.push(['respond', o]); } }; return r; };
const send = async (files, url) => { const p = fakePage(); await serveFromMemory(p, files); assert.equal(p.intercepting, true); const r = fakeReq(url); p.handler(r); await new Promise((x) => setImmediate(x)); return r.calls; };
const FILES = { 'index.html': '<p>hi</p>', 'app.js': 'x', 'style.css': 'y', 'data.json': '{}' };

test('request layer: only the app origin is answered, and only from the files in memory', async () => {
    const ok = await send(FILES, `${CHECK_ORIGIN}/index.html`);
    assert.equal(ok.length, 1); assert.equal(ok[0][0], 'respond'); assert.equal(ok[0][1].status, 200); assert.equal(ok[0][1].body, '<p>hi</p>'); assert.match(ok[0][1].contentType, /^text\/html/);
    assert.match((await send(FILES, `${CHECK_ORIGIN}/app.js`))[0][1].contentType, /^text\/javascript/);
    assert.match((await send(FILES, `${CHECK_ORIGIN}/style.css`))[0][1].contentType, /^text\/css/);
    assert.equal((await send(FILES, `${CHECK_ORIGIN}/`))[0][1].body, '<p>hi</p>', 'the root is the index page');
    for (const missing of ['/nope.js', '/../etc/passwd', '/%2e%2e/secret', '/constructor', '/__proto__', '/toString']) {
        const c = await send(FILES, `${CHECK_ORIGIN}${missing}`);
        assert.deepEqual([c[0][0], c[0][1].status], ['respond', 404], missing);
    }
});

test('request layer: every other origin, scheme, port and look-alike host is refused and never passed on', async () => {
    for (const url of ['https://example.test/x.js', 'http://127.0.0.1:9/x', 'http://localhost:8080/', 'file:///etc/passwd', 'ws://example.test/', 'ftp://example.test/a',
        'http://app.check.invalid/index.html', 'https://app.check.invalid:8443/index.html', 'https://app.check.invalid.example.test/index.html', 'https://user@example.test/', 'https://example.test/?u=https://app.check.invalid/']) {
        const c = await send(FILES, url);
        assert.deepEqual(c, [['abort', 'blockedbyclient']], url);
    }
});

test('request layer: data and blob addresses stay inside the page; a request it cannot read is aborted, not passed on', async () => {
    assert.deepEqual(await send(FILES, 'data:text/plain,hello'), [['continue']]);
    assert.deepEqual(await send(FILES, 'blob:https://app.check.invalid/1234'), [['continue']]);
    const c = await send(FILES, 'not a url at all');
    assert.equal(c.length, 1); assert.equal(c[0][0], 'abort'); assert.notEqual(c[0][0], 'continue');
});

// ---- extraction: a clause that says the opposite is not an ask
test('extractRequirements: a clause that says "no", "not", "without", "never", "nothing" is not turned into an ask', () => {
    for (const prompt of ['A calculator with no database and no sign up, nothing is saved', 'does not need a form or any buttons to press', 'without a database', 'it never saves anything', "don't store anything on the device", 'no buttons', 'It has nothing to click']) {
        assert.deepEqual(extractRequirements({ prompt }), [], prompt);
    }
    assert.deepEqual(extractRequirements({ prompt: '', plan: { summary: 's', style: 'x', features: ['no login or database', 'a start button'] } }).map((r) => r.kind), ['button']);
    // the positive half of a sentence is still read
    assert.deepEqual(extractRequirements({ prompt: 'has a "Start" button but no sign up form' }).map((r) => r.kind), ['button']);
    assert.deepEqual(extractRequirements({ prompt: 'A notes app that saves what I type, without ads' }).map((r) => r.kind), ['storage']);
    // words that only contain the letters are not negations
    assert.deepEqual(extractRequirements({ prompt: 'a notes app with a button' }).map((r) => r.kind), ['button']);
    assert.deepEqual(extractRequirements({ prompt: 'a nonogram game with a form' }).map((r) => r.kind), ['form']);
});

// ---- the checklist's database check: a table handle taken at load time is still a write
const dbPage = (script) => ({ 'index.html': page(`<input id="t"><button id="add">Add</button><script src="vibe.js"></script><script>${script}</script>`) });
const ASK_DB = extractRequirements({ prompt: 'store the items in a database' });
const dbRun = (files) => runRequirementChecks(files, ASK_DB, { chrome: CHROME, vibe: true });

real('db check: a write counts however the app reached the table (late lookup, a handle taken at load, a destructured function, upsert-free update/delete)', async () => {
    const late = await dbRun(dbPage(`document.getElementById('add').onclick=async()=>{ await vibe.db.from('items').insert({text:'a'}); }`));
    assert.equal(late[0].status, 'pass', JSON.stringify(late));
    const handle = await dbRun(dbPage(`const items = vibe.db.from('items'); document.getElementById('add').onclick=async()=>{ await items.insert({text:'a'}); }`));
    assert.equal(handle[0].status, 'pass', JSON.stringify(handle));
    const destructured = await dbRun(dbPage(`const {from}=vibe.db; document.getElementById('add').onclick=async()=>{ await from('items').insert({text:'a'}); }`));
    assert.equal(destructured[0].status, 'pass', JSON.stringify(destructured));
    const upd = await dbRun(dbPage(`const t = vibe.db.from('items'); document.getElementById('add').onclick=async()=>{ await t.update({text:'b'}, [{col:'id',op:'eq',val:'x'}]); await t.delete([{col:'id',op:'eq',val:'x'}]); }`));
    assert.equal(upd[0].status, 'pass', JSON.stringify(upd));
});

real('db check: an app that only reads, or only writes to the device, or writes once at load, still fails', async () => {
    const reads = await dbRun(dbPage(`const t = vibe.db.from('items'); document.getElementById('add').onclick=async()=>{ await t.select({}); }`));
    assert.equal(reads[0].status, 'fail', JSON.stringify(reads));
    const device = await dbRun(dbPage(`document.getElementById('add').onclick=()=>localStorage.setItem('a','b')`));
    assert.equal(device[0].status, 'fail');
    const onLoad = await dbRun(dbPage(`vibe.db.from('items').insert({text:'boot'}).catch(function(){}); document.getElementById('add').onclick=function(){}`));
    assert.equal(onLoad[0].status, 'fail', 'a write made while the page loaded is not evidence that using the app saves anything');
});

// ---- the checklist never holds the build for long
const fakeBrowser = (impl = {}) => { const b = { closed: 0, killed: 0, async newPage() { return new Promise(() => {}); }, async close() { b.closed += 1; await new Promise(() => {}); }, process() { return { kill() { b.killed += 1; } }; }, ...impl }; return b; };
const reqs = () => extractRequirements({ prompt: 'has a button. has a form. saves data' });

test('requirement checks: a browser that hangs everywhere returns by the overall limit, all unverified, and the browser process is killed', async () => {
    const b = fakeBrowser();
    const t0 = Date.now();
    const r = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: '/x', puppeteer: { launch: async () => b }, timeoutMs: 200, graceMs: 100 });
    assert.ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
    assert.ok(r.length === 3 && r.every((x) => x.status === 'unverified' && /timed out/.test(x.detail)), JSON.stringify(r));
    assert.equal(b.killed >= 1, true, 'the process was killed, not just asked to close');
});

test('requirement checks: a browser that never finishes starting is given up on', async () => {
    const t0 = Date.now();
    const r = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: '/x', puppeteer: { launch: () => new Promise(() => {}) }, timeoutMs: 200, graceMs: 100 });
    assert.ok(Date.now() - t0 < 2500);
    assert.ok(r.every((x) => x.status === 'unverified'));
});

test('requirement checks: results decided before the limit are kept', async () => {
    let n = 0;
    const b = fakeBrowser({ newPage: async () => { n += 1; if (n > 1) return new Promise(() => {}); throw new Error('first one cannot run'); } });
    const r = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: '/x', puppeteer: { launch: async () => b }, timeoutMs: 300, graceMs: 100 });
    assert.equal(r.length, 3); assert.ok(r.every((x) => x.status === 'unverified'));
});

real('requirement checks: an app that loops forever at load costs no more than the limit, ends unverified, and its Chrome is gone', async () => {
    let launched = null;
    const wrapped = { launch: async (o) => { launched = await puppeteer.launch(o); return launched; } };
    const t0 = Date.now();
    const r = await runRequirementChecks({ 'index.html': page('<button>go</button><script>while(true){}</script>') }, reqs(), { chrome: CHROME, puppeteer: wrapped, timeoutMs: 3000, graceMs: 1500 });
    const took = Date.now() - t0;
    assert.ok(took < 7000, `took ${took} ms`);
    assert.ok(r.every((x) => x.status === 'unverified'), JSON.stringify(r));
    await new Promise((x) => setTimeout(x, 300));
    const proc = launched.process();
    assert.ok(proc.killed || proc.exitCode !== null, 'the browser process is not left running');
});

// ---- the browser check can say it was unavailable
test('runtimeCheck: no browser, a missing library, or a browser that will not start is "unavailable" (a builder state), not "skipped" (a per-app result)', async () => {
    const files = { 'index.html': page('<p>hi</p>') };
    assert.deepEqual(await runtimeCheck(files, { chrome: undefined }), { problems: [], status: 'unavailable', reason: 'no_browser_configured' });
    const r = await runtimeCheck(files, { chrome: '/nonexistent/chrome-binary' });
    assert.equal(r.status, 'unavailable'); assert.equal(r.reason, puppeteer ? 'browser_launch_failed' : 'browser_library_missing'); assert.deepEqual(r.problems, []);
});

test('fullChecks: unavailable passes through with reportRuntime, the verdict is the same as ever, and the old call shape is untouched', async () => {
    const files = { 'index.html': page('<p>hi</p>') };
    assert.deepEqual(await fullChecks(files, { chrome: undefined, reportRuntime: true }), { ok: true, hasApp: true, problems: [], runtime: { status: 'unavailable', reason: 'no_browser_configured' } });
    assert.deepEqual(await fullChecks(files, { chrome: undefined }), { ok: true, hasApp: true, problems: [] });
});

real('runtimeCheck: a check that runs out of time on a working browser is still "skipped" (it ran, for this app)', async () => {
    const slow = await runtimeCheck({ 'index.html': page('<p>x</p>') }, { chrome: CHROME, timeoutMs: 1 });
    assert.equal(slow.status, 'skipped'); assert.equal(slow.reason, 'timeout');
});
