import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFiles, writeFiles, readProject } from '../../lib/files.js';
import { OpenRouterClient, ProviderError, parseModelTimeouts } from '../../lib/llm.js';
import { staticChecks } from '../../lib/checks.js';
import { generateApp, ranOutOfTime, CHANGE_TOO_LONG_MESSAGE } from '../../lib/generate.js';
import { makeOutcomeLogger } from '../../lib/outcome.js';

const GOOD_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="out">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('out').textContent='ok'}</script></body></html>`;
const block = (p, c) => `<file path="${p}">\n${c}\n</file>`;

// ---------- files
test('parseFiles tolerates prose and fences, skips vibedata.js, rejects bad paths', () => {
    const text = `Sure!\n${block('index.html', '```html\n<p>hi</p>\n```')}\n${block('../evil.js', 'x')}\n${block('/abs.js', 'x')}\n${block('vibedata.js', 'x')}\n${block('./js/app.js', 'let a=1')}`;
    const { files, rejected } = parseFiles(text);
    // a leading slash is normalized to a project-relative path (cannot escape), traversal is rejected
    assert.deepEqual(Object.keys(files).sort(), ['abs.js', 'index.html', 'js/app.js']);
    assert.equal(files['index.html'], '<p>hi</p>');
    assert.deepEqual(rejected, ['../evil.js']);
});
test('parseFiles accepts a complete html page whose closing tag is missing or malformed, but not a cut-off one', () => {
    const page = '<!doctype html><html><body><p>ok</p></body></html>';
    for (const tail of ['\n>', '\n```', '\n', '']) {
        const { files } = parseFiles(`<file path="index.html">\n${page}${tail}`);
        assert.equal(files['index.html'], page, `tail ${JSON.stringify(tail)}`);
    }
    assert.deepEqual(parseFiles('<file path="index.html">\n<!doctype html><html><body><p>cut off').files, {});
    assert.deepEqual(parseFiles('<file path="app.js">\nconsole.log(1)').files, {});
    assert.deepEqual(parseFiles('<file path="app.js">\n// </html>').files, {}); // only a page counts, whatever its text ends with
    assert.deepEqual(parseFiles(`<file path="index.html">\n${page}\nand then some prose`).files, {});
    assert.deepEqual(parseFiles(`<file path="../x.html">\n${page}`).files, {});
    const two = parseFiles(`<file path="a.js">\nvar a=1\n</file>\n<file path="index.html">\n${page}\n>`).files;
    assert.deepEqual(Object.keys(two).sort(), ['a.js', 'index.html']);
});

test('parseFiles returns nothing for prose-only replies', () => {
    assert.deepEqual(parseFiles('I cannot build that, but how about a simulator?').files, {});
});
test('writeFiles refuses to escape the project and readProject never truncates silently', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-'));
    writeFiles(dir, { 'index.html': 'a', 'js/app.js': 'b' });
    assert.equal(fs.readFileSync(path.join(dir, 'js/app.js'), 'utf8'), 'b');
    assert.throws(() => writeFiles(dir, { '../x.txt': 'no' }), /escapes/);
    const small = readProject(dir, { maxBytes: 100 });
    assert.equal(small.tooLarge, false);
    assert.deepEqual(Object.keys(small.files).sort(), ['index.html', 'js/app.js']);
    const big = readProject(dir, { maxBytes: 1 });
    assert.equal(big.tooLarge, true);
    fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- llm client
const resp = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const okBody = (text, extra = {}) => ({ choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { cost: 0.01 }, ...extra });
function fakeFetch(seq) { let i = 0; const calls = []; const f = async (url, opts) => { calls.push(JSON.parse(opts.body)); const r = seq[Math.min(i++, seq.length - 1)]; return r(); }; f.calls = calls; return f; }
const mk = (fetchImpl, o = {}) => new OpenRouterClient({ apiKey: 'k', fetchImpl, sleep: async () => {}, ...o });

test('llm retries 429 and then succeeds, tracking cost', async () => {
    const f = fakeFetch([resp(429, {}), resp(200, okBody('hi'))]);
    const c = mk(f);
    const r = await c.chat({ model: 'm', messages: [] });
    assert.equal(r.text, 'hi');
    assert.equal(f.calls.length, 2);
    assert.equal(c.spentToday, 0.01);
});
test('llm doubles max_tokens after an empty reply that hit the length limit', async () => {
    const f = fakeFetch([resp(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { cost: 0 } }), resp(200, okBody('answer'))]);
    const r = await mk(f).chat({ model: 'm', messages: [], maxTokens: 1000 });
    assert.equal(r.text, 'answer');
    assert.equal(f.calls[0].max_tokens, 1000);
    assert.equal(f.calls[1].max_tokens, 2000);
});
test('llm does not retry a non-retryable error', async () => {
    const f = fakeFetch([resp(401, {})]);
    await assert.rejects(mk(f).chat({ model: 'm', messages: [] }), (e) => e instanceof ProviderError && e.status === 401);
    assert.equal(f.calls.length, 1);
});
test('llm breaker opens after repeated failures and closes after the window', async () => {
    let t = 1000;
    const f = fakeFetch([resp(500, {})]);
    const c = mk(f, { now: () => t, maxAttempts: 1, breakerFailures: 2, breakerMs: 5000 });
    await assert.rejects(c.chat({ model: 'm', messages: [] }));
    assert.equal(c.isOpen('m'), false);
    await assert.rejects(c.chat({ model: 'm', messages: [] }));
    assert.equal(c.isOpen('m'), true);
    t += 6000;
    assert.equal(c.isOpen('m'), false);
});
test('llm stops when the daily budget is exceeded', async () => {
    const f = fakeFetch([resp(200, okBody('a', { usage: { cost: 2 } }))]);
    const c = mk(f, { dailyBudgetUsd: 1 });
    await c.chat({ model: 'm', messages: [] });
    await assert.rejects(c.chat({ model: 'm', messages: [] }), /budget/);
});

// ---------- checks
test('staticChecks accepts a good app and flags blank, external, syntax and viewport problems', () => {
    assert.equal(staticChecks({ 'index.html': GOOD_HTML }).ok, true);
    assert.deepEqual(staticChecks({ 'index.html': '<p>x</p>' }).problems, ['no usable index.html']);
    const ext = staticChecks({ 'index.html': GOOD_HTML.replace('<title>', '<script src="https://cdn.example.com/x.js"></script><title>') });
    assert.equal(ext.ok, false);
    assert.match(ext.problems.join(' '), /External URL/);
    const bad = staticChecks({ 'index.html': GOOD_HTML.replace("'ok'", "'ok'}}}") });
    assert.equal(bad.ok, false);
    assert.match(bad.problems.join(' '), /syntax error/);
    const novp = staticChecks({ 'index.html': GOOD_HTML.replace(/<meta name="viewport"[^>]*>/, '') });
    assert.deepEqual(novp.problems, ['missing viewport meta']);
    assert.equal(staticChecks({ 'index.html': GOOD_HTML, 'js/app.js': 'function (' }).ok, false);
});

// ---------- generate chain with fake providers
const fakeLlm = (script, { open = [] } = {}) => {
    const calls = [];
    return { calls, isOpen: (m) => open.includes(m), chat: async ({ model, messages }) => { calls.push({ model, n: messages.length }); const r = script[model]?.shift(); if (r instanceof Error) throw r; return { text: r, costUsd: 0.01 }; } };
};
const RULES = 'rules';

test('generate: first model passes', async () => {
    const llm = fakeLlm({ a: [block('index.html', GOOD_HTML)] });
    const r = await generateApp({ prompt: 'a counter', llm, models: ['a', 'b'], rules: RULES });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'a');
    assert.equal(r.fixes, 0);
    assert.equal(llm.calls.length, 1);
});
test('generate: the fix pass rescues a failing first draft', async () => {
    const llm = fakeLlm({ a: [block('index.html', '<p>blank</p>'), block('index.html', GOOD_HTML)] });
    const r = await generateApp({ prompt: 'x', llm, models: ['a'], rules: RULES });
    assert.equal(r.ok, true);
    assert.equal(r.fixes, 1);
    assert.equal(llm.calls.length, 2);
    assert.equal(llm.calls[1].n, 4); // system, user, assistant, fix request
});
test('generate: falls through to the next model after a provider error', async () => {
    const llm = fakeLlm({ a: [new ProviderError('HTTP 500', { retryable: true })], b: [block('index.html', GOOD_HTML)] });
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'b'], rules: RULES });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'b');
    assert.equal(r.attempts[0].cause, 'provider_error');
});
test('generate: skips a model whose breaker is open', async () => {
    const llm = fakeLlm({ b: [block('index.html', GOOD_HTML)] }, { open: ['a'] });
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'b'], rules: RULES });
    assert.equal(r.model, 'b');
    assert.equal(r.attempts[0].skipped, 'breaker open');
});
test('generate: prose-only reply is classified as declined_text without wasting a fix pass', async () => {
    const llm = fakeLlm({ a: ['How about a simulator instead?'] });
    const r = await generateApp({ prompt: 'x', llm, models: ['a'], rules: RULES });
    assert.equal(r.ok, false);
    assert.equal(r.cause, 'declined_text');
    assert.equal(llm.calls.length, 1);
});
test('generate: all models fail checks gives check_failed', async () => {
    const bad = block('index.html', '<p>blank</p>');
    const llm = fakeLlm({ a: [bad, bad], b: [bad, bad] });
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'b'], rules: RULES });
    assert.equal(r.ok, false);
    assert.equal(r.cause, 'check_failed');
    assert.equal(llm.calls.length, 4);
});
test('generate: an edit merges changed files into the existing project before checking', async () => {
    const existing = { 'index.html': GOOD_HTML, 'js/app.js': 'let a = 1;' };
    const llm = fakeLlm({ a: [block('js/app.js', 'let a = 2;')] });
    const r = await generateApp({ prompt: 'change a', kind: 'tweak', existing, llm, models: ['a'], rules: RULES });
    assert.equal(r.ok, true);
    assert.equal(r.files['js/app.js'], 'let a = 2;');
    assert.equal(r.files['index.html'], GOOD_HTML);
});

// ---------- outcome log
test('outcome logger writes one JSON line and coerces unknown results', () => {
    const lines = [];
    const log = makeOutcomeLogger({ file: null, write: (s) => lines.push(s) });
    log({ requestId: 'r1', kind: 'generate', result: 'ok', model: 'a' });
    log({ requestId: 'r2', kind: 'generate', result: 'mystery' });
    assert.equal(lines.length, 2);
    const a = JSON.parse(lines[0]);
    assert.equal(a.event, 'build_outcome');
    assert.equal(a.result, 'ok');
    assert.equal(JSON.parse(lines[1]).result, 'provider_error');
});

// ---------- secret scrubber
import { scrubSecrets, PLACEHOLDER } from '../../lib/scrub.js';
test('scrubSecrets redacts pasted credentials but leaves ordinary prompts alone', () => {
    const a = scrubSecrets('Build a real-time chat Ai Agent interface and add provider adapter Gemini - API key -AQ.Zz9FAKEfakeFAKEfakeFAKEfakeFAKEfakeFAKEfakeFAKE12');
    assert.equal(a.count >= 1, true);
    assert.equal(a.text.includes('AQ.Zz9'), false);
    assert.match(a.text, /REDACTED_SECRET/);
    const known = [
        'use AIza' + 'SyA1234567890abcdefghijklmnopqrstuvw for maps', 'my key sk-' + 'proj-abcdefghijklmnopqrstuvwxyz123456', 'token gh' + 'p_abcdefghijklmnopqrstuvwxyz0123456789',
        'aws AK' + 'IAABCDEFGHIJKLMNOP', 'stripe sk_' + 'live_abcdefghijklmnopqrstuv1234', 'password: Sup3rSecretValue1234567890',
        'jwt ey' + 'JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSJ9.abcdefghijklmnop',
    ];
    for (const k of known) { const r = scrubSecrets(k); assert.equal(r.count >= 1, true, k); assert.match(r.text, /REDACTED_SECRET/, k); }
    for (const clean of ['Build a tiny todo list app with add and delete', 'a weather app with a 5-day forecast and an api key input field', 'password strength meter with a show password toggle', 'token bucket rate limiter visualizer', 'https://example.com/some/really/long/path-with-no-secrets-at-all']) {
        const r = scrubSecrets(clean);
        assert.equal(r.count, 0, clean);
        assert.equal(r.text, clean);
    }
    assert.equal(PLACEHOLDER, '[REDACTED_SECRET]');
});

// ---------- overall build deadline
test('llm stops waiting at the build deadline instead of retrying past it', async () => {
    const hang = (url, opts) => new Promise((_, rej) => { opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }); });
    const c = new OpenRouterClient({ apiKey: 'k', fetchImpl: hang, sleep: async () => {} });
    const t0 = Date.now();
    await assert.rejects(c.chat({ model: 'm', messages: [], timeoutMs: 60000, deadline: Date.now() + 3300 }), (e) => e.deadline === true);
    assert.equal(Date.now() - t0 < 6000, true, `took ${Date.now() - t0}ms`);
    assert.equal(c.isOpen('m'), false); // running out of build time is not the model's health problem
});
test('generate: a spent time budget stops the chain with cause timeout', async () => {
    const llm = { isOpen: () => false, chat: async () => { const e = new Error('deadline exceeded'); e.deadline = true; throw e; } };
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'b', 'c'], rules: 'r' });
    assert.equal(r.ok, false);
    assert.equal(r.cause, 'timeout');
    assert.equal(r.attempts.length, 1); // did not try the other models
    const t = await generateApp({ prompt: 'x', llm, models: ['a'], rules: 'r', deadlineMs: 1000 });
    assert.equal(t.cause, 'timeout');
});

test('generate: a per-build call limit stops a fallthrough storm', async () => {
    const bad = block('index.html', '<p>blank</p>');
    const llm = fakeLlm({ a: [bad, bad], b: [bad, bad], c: [bad, bad] });
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'b', 'c'], rules: RULES, maxCalls: 3 });
    assert.equal(r.ok, false);
    assert.equal(llm.calls.length, 3); // a (draft + fix), then b (draft) and no more
    assert.equal(r.attempts.at(-1).cause === 'budget' || r.attempts.at(-1).cause === 'check_failed', true);
});

test('generate: an async check that fails once feeds its problem back and the fix pass succeeds', async () => {
    const { generateApp } = await import('../../lib/generate.js');
    const good = '<file path="index.html">' + '<html><meta name="viewport" content="x"><body>'.padEnd(300, 'a') + '</body></html></file>';
    const replies = [good, good];
    const seen = [];
    const llm = { isOpen: () => false, chat: async ({ messages }) => { seen.push(messages.length); return { text: replies.shift(), costUsd: 0 }; } };
    let calls = 0;
    const check = async () => (++calls === 1 ? { ok: false, problems: ['runtime error: boom'] } : { ok: true });
    const r = await generateApp({ prompt: 'x', llm, models: ['m'], rules: 'r', check });
    assert.equal(r.ok, true);
    assert.equal(r.fixes, 1);
    assert.deepEqual(seen, [2, 4]);
});

// ---------- a model that hangs must not use up the time of the models after it
// A fetch that never answers the models in `hangs` (the call's own timer aborts it) and answers the rest at once.
// Time is faked: an aborted call moves the clock by the call's timeout, so the test runs in milliseconds.
function hangingClient(hangs) {
    const clock = { t: 0 };
    const asked = [];
    const client = new OpenRouterClient({ apiKey: 'k', now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, fetchImpl: async (_u, o) => {
        const { model } = JSON.parse(o.body);
        asked.push(model);
        if (hangs.includes(model)) { clock.t += 150100; const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
        return { ok: true, status: 200, text: async () => JSON.stringify(okBody(block('index.html', GOOD_HTML.replace('go', 'went')))) };
    } });
    return { client, asked, clock };
}
test('generate: when the first model hangs, the next one is asked within the same build', async () => {
    const { client, asked, clock } = hangingClient(['a']);
    const r = await generateApp({ prompt: 'x', kind: 'tweak', existing: { 'index.html': GOOD_HTML }, llm: client, models: ['a', 'b', 'c'], rules: 'r', deadlineMs: 480000, now: () => clock.t });
    assert.deepEqual(asked, ['a', 'b']);
    assert.equal(r.ok, true);
    assert.equal(r.model, 'b');
    assert.ok(clock.t < 200000, `took ${clock.t} ms`);
});
test('generate: the last model keeps its retries after a timeout', async () => {
    const { client, asked, clock } = hangingClient(['a']);
    const r = await generateApp({ prompt: 'x', llm: client, models: ['a'], rules: 'r', deadlineMs: 480000, now: () => clock.t });
    assert.equal(r.ok, false);
    assert.equal(asked.length, 3);
});
// #483: a change whose first model used most of the time does not start another whole attempt that the deadline would cut off
test('generate: a change does not start another model when a full call no longer fits (#483)', async () => {
    const clock = { t: 0 };
    const asked = [];
    // model a: each reply takes 170 s and fails the checks (draft + one repair = 340 s); b would need a whole new attempt
    const llm = { isOpen: () => false, chat: async (o) => { asked.push(o.model); clock.t += 170000; return { text: block('index.html', '<p>x</p>'), costUsd: 0.01 }; } };
    const r = await generateApp({ prompt: 'x', kind: 'tweak', existing: { 'index.html': GOOD_HTML }, llm, models: ['a', 'b', 'c'], rules: 'r', deadlineMs: 480000, fallbackMinMs: 150000, now: () => clock.t });
    assert.equal(r.ok, false);
    assert.deepEqual(asked, ['a', 'a']);
    assert.equal(clock.t, 340000, 'the person hears at 340 s, not at the 480 s deadline');
    assert.equal(r.attempts[0].ms, 340000);
    assert.deepEqual({ model: r.attempts[1].model, cause: r.attempts[1].cause }, { model: 'b', cause: 'timeout' });
    assert.equal(ranOutOfTime(r), true);
});
test('generate: with a full call left, the next model is still asked (#483)', async () => {
    const { client, asked, clock } = hangingClient(['a']);
    const r = await generateApp({ prompt: 'x', kind: 'tweak', existing: { 'index.html': GOOD_HTML }, llm: client, models: ['a', 'b'], rules: 'r', deadlineMs: 480000, fallbackMinMs: 150000, now: () => clock.t });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'b');
    assert.deepEqual(asked, ['a', 'b']);
    assert.ok(r.attempts[0].ms >= 150000 && r.attempts[1].ms === 0);
});
test('generate: the last model of a change does not retry a timeout that could not finish before the deadline (#483)', async () => {
    const { client, asked, clock } = hangingClient(['a', 'b']);
    const r = await generateApp({ prompt: 'x', kind: 'tweak', existing: { 'index.html': GOOD_HTML }, llm: client, models: ['a', 'b'], rules: 'r', deadlineMs: 420000, fallbackMinMs: 150000, now: () => clock.t });
    assert.equal(r.ok, false);
    assert.deepEqual(asked, ['a', 'b'], 'b timed out at ~300 s with ~120 s left: no retry that the deadline would cut off');
    assert.ok(clock.t < 310000, `took ${clock.t} ms`);
    assert.equal(ranOutOfTime(r), true);
});
test('llm: retryMinMs stops a timeout retry only when too little time is left', async () => {
    const clock = { t: 0 };
    let n = 0;
    const fetchImpl = async () => { n += 1; if (n === 1) { clock.t += 150100; const e = new Error('aborted'); e.name = 'AbortError'; throw e; } return { ok: true, status: 200, text: async () => JSON.stringify(okBody('hi')) }; };
    const c = new OpenRouterClient({ apiKey: 'k', fetchImpl, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
    assert.equal((await c.chat({ model: 'm', messages: [], deadline: 480000, retryMinMs: 150000 })).text, 'hi'); // ~330 s left: retried
    n = 0; clock.t = 0;
    await assert.rejects(c.chat({ model: 'm', messages: [], deadline: 250000, retryMinMs: 150000 }), /timeout/); // ~100 s left: not retried
    assert.equal(n, 1);
});
test('a change that ran out of time is told so, not "please try again" (#483)', () => {
    assert.equal(ranOutOfTime({ cause: 'check_failed', attempts: [{ cause: 'check_failed' }, { cause: 'provider_error', error: 'timeout' }] }), true);
    assert.equal(ranOutOfTime({ cause: 'check_failed', attempts: [{ cause: 'check_failed' }] }), false);
    assert.match(CHANGE_TOO_LONG_MESSAGE, /unchanged/);
    assert.match(CHANGE_TOO_LONG_MESSAGE, /smaller/);
    assert.doesNotMatch(CHANGE_TOO_LONG_MESSAGE, /try again/i);
});
test('llm still retries a rate limit when told not to retry a timeout', async () => {
    const f = fakeFetch([resp(429, {}), resp(200, okBody('hi'))]);
    assert.equal((await mk(f).chat({ model: 'm', messages: [], retryTimeouts: false })).text, 'hi');
});
test('generate: a repair call may not retry a timeout either while another model is left', async () => {
    const seen = [];
    const llm = { isOpen: () => false, chat: async (o) => { seen.push([o.model, o.retryTimeouts]); return { text: block('index.html', o.model === 'b' ? GOOD_HTML : '<p>x</p>'), costUsd: 0 }; } };
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'b'], rules: 'r' });
    assert.equal(r.model, 'b');
    assert.deepEqual(seen, [['a', false], ['a', false], ['b', true]]);
});

// ---------- a provider that refuses the whole account (25 Dec 2026: every openai/* call -> 403 "violation of provider Terms Of Service")
test('an account refusal opens the breaker for an hour at the first 403; an ordinary 403 still needs three', async () => {
    let clock = 1_000_000;
    const reply = (body) => async () => new Response(JSON.stringify(body), { status: 403 });
    const tos = { error: { message: 'The request is prohibited due to a violation of provider Terms Of Service.', code: 403 } };
    const c = new OpenRouterClient({ apiKey: 'k', fetchImpl: reply(tos), sleep: async () => {}, now: () => clock });
    await assert.rejects(c.chat({ model: 'openai/x', messages: [] }), (e) => e.status === 403 && /account refused/.test(e.message));
    assert.equal(c.isOpen('openai/x'), true);
    clock += 59 * 60_000; assert.equal(c.isOpen('openai/x'), true);
    clock += 2 * 60_000; assert.equal(c.isOpen('openai/x'), false);
    const plain = new OpenRouterClient({ apiKey: 'k', fetchImpl: reply({ error: { message: 'Forbidden' } }), sleep: async () => {}, now: () => clock });
    await assert.rejects(plain.chat({ model: 'm', messages: [] }), (e) => e.message === 'HTTP 403');
    assert.equal(plain.isOpen('m'), false);
});

// ---------- per-model call time limits (26 Dec 2026: deepseek cut off at 150 s on 23 calls while openai/* was refused)
test('parseModelTimeouts reads model=ms pairs and skips bad or out-of-range parts', () => {
    assert.deepEqual(parseModelTimeouts('deepseek/deepseek-v4-pro=270000, moonshotai/kimi=90000'), { 'deepseek/deepseek-v4-pro': 270000, 'moonshotai/kimi': 90000 });
    assert.deepEqual(parseModelTimeouts('a=5, b=999999, =100000, c=x, d'), {});
    assert.deepEqual(parseModelTimeouts(''), {});
    assert.deepEqual(parseModelTimeouts(undefined), {});
});
test('generate: a model with its own time limit gets it on the draft and the repair; other models keep the default', async () => {
    const seen = [];
    let n = 0;
    const llm = { isOpen: () => false, chat: async (o) => {
        seen.push([o.model, o.timeoutMs]);
        if (o.model === 'a') throw new ProviderError('HTTP 500', { retryable: true });
        n += 1;
        return { text: block('index.html', n === 1 ? '<p>x</p>' : GOOD_HTML), costUsd: 0 };
    } };
    const r = await generateApp({ prompt: 'x', llm, models: ['a', 'slow'], rules: 'r', timeouts: { slow: 270000 } });
    assert.equal(r.ok, true);
    assert.equal(r.model, 'slow');
    assert.deepEqual(seen, [['a', undefined], ['slow', 270000], ['slow', 270000]]);
});
test('generate: a slow model that needs 200 s finishes with a 270 s limit and fails with the 150 s default', async () => {
    const run = async (timeouts) => {
        const clock = { t: 0 };
        // the reply takes 200 s; a call is cut off at min(its limit, time left), the client default being 150 s
        const llm = { isOpen: () => false, chat: async (o) => {
            const limit = Math.min(o.timeoutMs ?? 150000, 480000 - clock.t);
            if (limit < 200000) { clock.t += limit; const e = new ProviderError('timeout', { retryable: true }); throw e; }
            clock.t += 200000;
            return { text: block('index.html', GOOD_HTML), costUsd: 0 };
        } };
        return generateApp({ prompt: 'x', llm, models: ['deepseek'], rules: 'r', now: () => clock.t, timeouts, maxCalls: 1 });
    };
    assert.equal((await run({ deepseek: 270000 })).ok, true);
    assert.equal((await run(null)).ok, false);
});
