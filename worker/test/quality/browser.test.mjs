// The browser-check status and the requirement checklist. The real-browser tests need Chrome and puppeteer-core (they skip, loudly, without them);
// the rest use a fake browser so the plumbing is covered everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runtimeCheck, runtimeProblems, fullChecks } from '../../lib/browsercheck.js';
import { extractRequirements, runRequirementChecks } from '../../lib/requirements.js';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
delete process.env.CHROME_PATH; // these tests choose their browser explicitly; a developer's shell setting must not change them
let hasPuppeteer = true;
try { await import('puppeteer-core'); } catch { hasPuppeteer = false; }
const real = (n, f) => test(n, { skip: CHROME && hasPuppeteer ? false : 'needs Chrome and puppeteer-core installed' }, f);

const page = (body, head = '') => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title>${head}</head><body>${body}<!--${'x'.repeat(200)}--></body></html>`;

// ---- browser check status
test('runtimeCheck: no browser configured is reported as unavailable, and runtimeProblems still returns no problems (fails open, unchanged)', async () => {
    const files = { 'index.html': page('<p>hi</p>') };
    assert.deepEqual(await runtimeCheck(files, { chrome: undefined }), { problems: [], status: 'unavailable', reason: 'no_browser_configured' });
    assert.deepEqual(await runtimeProblems(files, { chrome: undefined }), []);
});

test('runtimeCheck: a browser that will not start is unavailable with its own reason', async () => {
    const r = await runtimeCheck({ 'index.html': page('<p>hi</p>') }, { chrome: '/nonexistent/chrome-binary' });
    assert.equal(r.status, 'unavailable'); assert.equal(r.reason, hasPuppeteer ? 'browser_launch_failed' : 'browser_library_missing'); assert.deepEqual(r.problems, []);
});

real('runtimeCheck: a clean app is passed, a throwing app is failed with its problem, a check that runs out of time is skipped as a timeout', async () => {
    const ok = await runtimeCheck({ 'index.html': page('<button onclick="1">go</button>') }, { chrome: CHROME });
    assert.deepEqual(ok, { problems: [], status: 'passed', reason: null });
    const bad = await runtimeCheck({ 'index.html': page('<button onclick="nope()">go</button>') }, { chrome: CHROME });
    assert.equal(bad.status, 'failed'); assert.equal(bad.reason, 'app_errors'); assert.match(bad.problems[0], /runtime error/);
    const slow = await runtimeCheck({ 'index.html': page('<p>x</p>') }, { chrome: CHROME, timeoutMs: 1 });
    assert.equal(slow.status, 'skipped'); assert.equal(slow.reason, 'timeout');
});

test('fullChecks: the verdict and the returned object are unchanged unless reportRuntime is asked for', async () => {
    const files = { 'index.html': page('<p>hi</p>') };
    const plain = await fullChecks(files, { chrome: undefined });
    assert.deepEqual(plain, { ok: true, hasApp: true, problems: [] });
    const withStatus = await fullChecks(files, { chrome: undefined, reportRuntime: true });
    assert.deepEqual(withStatus, { ok: true, hasApp: true, problems: [], runtime: { status: 'unavailable', reason: 'no_browser_configured' } });
    const staticFail = await fullChecks({ 'index.html': 'tiny' }, { reportRuntime: true });
    assert.equal(staticFail.ok, false); assert.equal('runtime' in staticFail, false); // the browser never ran, so nothing is claimed about it
});

// ---- requirement extraction
test('extractRequirements: reads explicit asks from the prompt, deterministically, with kinds and quoted button labels', () => {
    const prompt = 'A habit tracker with a "Add habit" button, a form to enter the habit name, and it saves everything. Make it pretty.';
    const a = extractRequirements({ prompt });
    const b = extractRequirements({ prompt });
    assert.deepEqual(a, b);
    const kinds = a.map((r) => r.kind);
    assert.ok(kinds.includes('button') && kinds.includes('form') && kinds.includes('storage'), kinds.join());
    assert.equal(a.find((r) => r.kind === 'button').label, 'Add habit');
    assert.ok(a.every((r) => r.id && r.text.length <= 100 && r.source === 'prompt'));
    assert.ok(a.filter((r) => r.testable).every((r) => r.kind !== 'other'));
});

test('extractRequirements: plan features count too, ask words without a testable kind are listed as other, nothing explicit gives an empty list, the list is capped', () => {
    const r = extractRequirements({ prompt: '', plan: { summary: 's', style: 'x', features: ['saves laps to the device', 'shows a leaderboard'] } });
    assert.deepEqual(r.map((x) => [x.kind, x.source, x.testable]), [['storage', 'plan', true], ['other', 'plan', false]]);
    assert.deepEqual(extractRequirements({ prompt: 'a blue thing' }), []);
    assert.deepEqual(extractRequirements({}), []);
    const many = extractRequirements({ prompt: Array.from({ length: 40 }, (_, i) => `has button number ${i}`).join('. ') });
    assert.equal(many.length, 12);
});

test('extractRequirements: a button without a quoted label is a plain "a button exists" ask (no guessed label)', () => {
    const r = extractRequirements({ prompt: 'a big red button that adds a point' }).find((x) => x.kind === 'button');
    assert.equal('label' in r, false);
});

// ---- running the checks: plumbing with a fake browser
const reqs = () => extractRequirements({ prompt: 'has a button. has a form. saves data' });
const fakePuppeteer = (impl) => ({ launch: async () => impl });

test('runRequirementChecks: untestable items are unverified with the reason, never passed; no browser leaves everything unverified', async () => {
    const r = await runRequirementChecks({ 'index.html': page('') }, extractRequirements({ prompt: 'shows a leaderboard' }), { chrome: undefined });
    assert.equal(r[0].status, 'unverified'); assert.match(r[0].detail, /no automatic check/);
    const r2 = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: undefined });
    assert.ok(r2.every((x) => x.status === 'unverified'));
    assert.deepEqual(await runRequirementChecks({ 'index.html': page('') }, [], { chrome: undefined }), []);
});

test('runRequirementChecks: a browser that breaks leaves unverified results and never throws', async () => {
    const boom = { launch: async () => { throw new Error('no launch'); } };
    const r = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: '/x', puppeteer: boom });
    assert.ok(r.every((x) => x.status === 'unverified'));
    const pageThatThrows = { newPage: async () => { throw new Error('crash'); }, close: async () => {} };
    const r2 = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: '/x', puppeteer: fakePuppeteer(pageThatThrows) });
    assert.ok(r2.every((x) => x.status === 'unverified' && /could not run|could not be completed/.test(x.detail)));
});

test('runRequirementChecks: a spent time budget leaves the rest unverified', async () => {
    const r = await runRequirementChecks({ 'index.html': page('') }, reqs(), { chrome: '/x', puppeteer: fakePuppeteer({ newPage: async () => { throw new Error('x'); }, close: async () => {} }), timeoutMs: -1 });
    assert.ok(r.every((x) => x.status === 'unverified' && /time budget/.test(x.detail)));
});

// ---- running the checks: real browser
const run = (files, prompt, o = {}) => runRequirementChecks(files, extractRequirements({ prompt }), { chrome: CHROME, ...o });
const by = (res, kind) => res.find((r) => r.kind === kind);

real('button: found and clicked passes; no button fails; a labelled button must carry that label; a click that throws fails', async () => {
    const ok = await run({ 'index.html': page('<button id="b" onclick="document.title=1">Add habit</button>') }, 'has a "Add habit" button');
    assert.equal(by(ok, 'button').status, 'pass', JSON.stringify(ok));
    const none = await run({ 'index.html': page('<p>nothing to click</p>') }, 'has a button');
    assert.equal(by(none, 'button').status, 'fail');
    const wrong = await run({ 'index.html': page('<button>Save</button>') }, 'has a "Delete all" button');
    assert.equal(by(wrong, 'button').status, 'fail'); assert.match(by(wrong, 'button').detail, /Delete all/);
    const boom = await run({ 'index.html': page('<button onclick="throw new Error(\'x\')">Go</button>') }, 'has a button');
    assert.equal(by(boom, 'button').status, 'fail');
});

real('form: a real form that submits passes; a form that cannot submit fails; inputs with a button that changes the page pass; inputs that do nothing fail', async () => {
    const good = await run({ 'index.html': page('<form onsubmit="event.preventDefault();document.title=1"><input name="n"><button type="submit">Send</button></form>') }, 'has a contact form');
    assert.equal(by(good, 'form').status, 'pass', JSON.stringify(good));
    const blocked = await run({ 'index.html': page('<form><input name="n" pattern="[0-9]{9}" required><button>Send</button></form>') }, 'has a contact form');
    assert.equal(by(blocked, 'form').status, 'fail');
    const loose = await run({ 'index.html': page('<input id="i"><button onclick="document.body.appendChild(document.createElement(\'p\')).textContent=document.getElementById(\'i\').value">Add</button>') }, 'has a form');
    assert.equal(by(loose, 'form').status, 'pass', JSON.stringify(loose));
    const dead = await run({ 'index.html': page('<input id="i"><button>Add</button>') }, 'has a form');
    assert.equal(by(dead, 'form').status, 'fail');
});

real('storage: a write to localStorage while using the controls passes; none fails; a write made only at page load does not count', async () => {
    const saves = await run({ 'index.html': page('<input id="i"><button onclick="localStorage.setItem(\'k\',document.getElementById(\'i\').value)">Save</button>') }, 'it saves the note');
    assert.equal(by(saves, 'storage').status, 'pass', JSON.stringify(saves));
    const none = await run({ 'index.html': page('<button>Save</button>') }, 'it saves the note');
    assert.equal(by(none, 'storage').status, 'fail');
    const onLoad = await run({ 'index.html': page('<button>Save</button><script>localStorage.setItem("boot","1")</script>') }, 'it saves the note');
    assert.equal(by(onLoad, 'storage').status, 'fail');
});

real('db: unverified when the app database is not enabled for the build; with it, a vibe.db write passes and a missing one fails', async () => {
    const files = { 'index.html': page('<button onclick="vibe.db.from(\'notes\').insert({text:\'a\'}).catch(function(){})">Add</button>', '<script src="vibe.js"></script>') };
    const off = await run(files, 'store everything in a database');
    assert.equal(by(off, 'db').status, 'unverified'); assert.match(by(off, 'db').detail, /not enabled/);
    const on = await run(files, 'store everything in a database', { vibe: true });
    assert.equal(by(on, 'db').status, 'pass', JSON.stringify(on));
    const deviceOnly = await run({ 'index.html': page('<button onclick="localStorage.setItem(1,1)">Add</button>') }, 'store everything in a database', { vibe: true });
    assert.equal(by(deviceOnly, 'db').status, 'fail'); assert.match(by(deviceOnly, 'db').detail, /does not use the app database/);
});

real('two asks of the same kind share one executed check, and the result list keeps the order and ids of the extracted list', async () => {
    const reqList = extractRequirements({ prompt: 'has a button to add. has a button to remove' });
    const res = await runRequirementChecks({ 'index.html': page('<button>go</button>') }, reqList, { chrome: CHROME });
    assert.deepEqual(res.map((r) => r.id), reqList.map((r) => r.id));
    assert.ok(res.every((r) => r.status === 'pass'));
});
