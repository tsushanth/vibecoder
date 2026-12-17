// "Ask, then build" in the worker: parsing the question, what the generator does with it, and the real worker process against a
// local stand-in model provider and a local stand-in API. Nothing leaves this machine and no model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { ASK_FIX_PROMPT, normalizeQuestion, parseAsk, withAskRules } from '../../lib/ask.js';
import { BUILD_RULES, buildMessages, generateApp } from '../../lib/generate.js';

const APP = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title></head><body><button id="b">go</button><div id="o">${'x'.repeat(120)}</div><script>document.getElementById('b').onclick=()=>{document.getElementById('o').textContent='ok'}</script></body></html>`;
const FILE = `<file path="index.html">\n${APP}\n</file>`;
const Q = { question: 'I cannot reach your devices. What would help?', options: [{ label: 'Checklist', result: 'Ticked by hand.' }, { label: 'Practice panel', result: 'Made-up devices.' }] };
const ASK = `<ask>\n${JSON.stringify(Q)}\n</ask>`;

function fakeLlm(replies) {
    const calls = [];
    return { calls, isOpen: () => false, chat: async ({ messages }) => { calls.push(structuredClone(messages)); const text = replies[Math.min(calls.length - 1, replies.length - 1)]; return { text, costUsd: 0.001 }; } };
}
const run = (replies, extra = {}) => { const llm = fakeLlm(replies); return generateApp({ prompt: 'control my lights', llm, models: ['a', 'b'], rules: 'RULES', ...extra }).then((r) => ({ r, llm })); };

test('without ask:true every prompt is what it was, and a question from the model counts as a refusal', async () => {
    const plain = buildMessages({ rules: 'RULES', prompt: 'x' });
    assert.deepEqual(buildMessages({ rules: 'RULES', prompt: 'x', ask: false }), plain);
    assert.ok(plain[1].content.endsWith(BUILD_RULES)); assert.match(BUILD_RULES, /never ask the user questions/); assert.doesNotMatch(plain[1].content, /<ask>/);
    const { r } = await run([ASK, FILE]);
    assert.equal(r.ok, true); assert.equal(r.question, undefined); assert.equal(r.model, 'b'); assert.equal(r.attempts[0].cause, 'declined_text');
});

test('ask rules replace the never-ask line and keep every other rule', () => {
    const asking = withAskRules(BUILD_RULES);
    assert.doesNotMatch(asking, /never ask the user questions; if the request is unsafe/);
    for (const line of BUILD_RULES.split('\n').slice(0, -1)) assert.ok(asking.includes(line), line);
    assert.match(asking, /BUILD, without asking, is the normal case/);
    assert.ok(buildMessages({ rules: 'RULES', prompt: 'x', ask: true })[1].content.endsWith(asking));
});

test('an edit is never turned into a question', () => {
    const m = buildMessages({ rules: 'RULES', kind: 'tweak', prompt: 'x', existing: { 'index.html': APP }, ask: true });
    assert.doesNotMatch(m[1].content, /BUILD OR ASK/);
});

test('one call returns either the app or the question', async () => {
    const built = await run([FILE], { ask: true });
    assert.equal(built.r.ok, true); assert.ok(built.r.files['index.html']); assert.equal(built.llm.calls.length, 1);
    const asked = await run([ASK], { ask: true });
    assert.equal(asked.r.ok, true); assert.equal(asked.r.files, undefined); assert.equal(asked.llm.calls.length, 1);
    assert.deepEqual(asked.r.question, Q);
    const both = await run([`${ASK}\n${FILE}`], { ask: true });
    assert.ok(both.r.question, 'a question wins over files sent with it');
});

test('an unreadable question is asked for again, never turned into "now build it"', async () => {
    const { r, llm } = await run(['<ask>{"question": broken</ask>', ASK], { ask: true });
    assert.ok(r.question); assert.equal(llm.calls.length, 2); assert.equal(llm.calls[1].at(-1).content, ASK_FIX_PROMPT);
    const never = await run(['<ask>nope</ask>', '<ask>nope</ask>', FILE], { ask: true });
    assert.equal(never.r.ok, true, 'the next model still gets its turn'); assert.equal(never.r.model, 'b');
});

test('a failed build is repaired as before: the repair reply is not taken as a question', async () => {
    const { r } = await run(['<file path="index.html">\nshort\n</file>', ASK, FILE], { ask: true });
    assert.equal(r.ok, true); assert.equal(r.question, undefined); assert.equal(r.model, 'b');
});

test('parseAsk: only a block outside the app files, 2 to 4 usable options', () => {
    assert.deepEqual(parseAsk(`<file path="index.html">\n<p>${ASK}</p>\n</file>`), { present: false });
    assert.deepEqual(parseAsk('plain text'), { present: false });
    assert.ok(parseAsk(`<ask>\n\`\`\`json\n${JSON.stringify(Q)}\n\`\`\`\n</ask>`).question);
    assert.ok(parseAsk(`<ask>${JSON.stringify(Q)}`).question, 'a missing closing tag is tolerated');
    for (const bad of ['<ask></ask>', '<ask>{}</ask>', `<ask>${JSON.stringify({ question: 'q', options: [{ label: 'one' }] })}</ask>`]) assert.deepEqual(parseAsk(bad), { present: true, question: null });
    const many = normalizeQuestion({ question: 'q', options: ['a', 'a', 'b', 'c', 'd', 'e'].map((label) => ({ label })) });
    assert.deepEqual(many.options.map((o) => o.label), ['a', 'b', 'c', 'd']);
    assert.ok(!/http/.test(normalizeQuestion({ question: 'see https://x.test now', options: Q.options }).question));
    const extra = normalizeQuestion({ question: 'q', options: [{ label: '1. Demo' }, { label: '2) 3D viewer' }, { label: 'Otra cosa' }, { label: '4. 기타 (직접 입력)' }] });
    assert.deepEqual(extra.options.map((o) => o.label), ['Demo', '3D viewer'], 'numbering and a "something else" option are the app\'s job');
    assert.deepEqual(normalizeQuestion({ question: 'q', options: [{ label: 'Other apps blocker' }, { label: 'B' }] }).options.length, 2);
});

// ---------- the real worker process
const WORKER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SECRET = 'e2e-worker-secret';
const serve = (handler) => new Promise((resolve) => {
    const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => handler(req, res, b)); });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
});
const freePort = async () => { const s = await serve(() => {}); s.srv.close(); return s.port; };

async function worker(reply, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-ask-'));
    const providerCalls = []; const apiCalls = []; const progressCalls = [];
    const p = await serve((req, res, b) => { providerCalls.push(JSON.parse(b)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { cost: 0.001 } })); });
    // The worker also posts its stage to the API's progress route (/progress, next to build-complete, #422); only the
    // build-complete callback counts as "called back".
    const api = await serve((req, res, b) => { (req.url.split('?')[0].endsWith('/progress') ? progressCalls : apiCalls).push(JSON.parse(b)); res.end('{"success":true}'); });
    const port = await freePort();
    const child = spawn(process.execPath, ['server.js'], { cwd: WORKER_DIR, stdio: ['ignore', 'pipe', 'pipe'], env: {
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, FAILURE_REPORTER_DISABLED: '1', NODE_ENV: 'test', WORKER_PORT: String(port), WORKER_SECRET: SECRET,
        OUTCOME_LOG: path.join(dir, 'outcomes.jsonl'), OPENROUTER_API_KEY: 'local-standin-provider-key', OPENROUTER_BASE_URL: `http://127.0.0.1:${p.port}`,
        DIRECT_PERCENT: '100', CHROME_PATH: '', CLAUDE_BROKER_SECRET_FILE: path.join(dir, 'none'),
    } });
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    try {
        for (let i = 0; ; i++) {
            try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* not up yet */ }
            if (i > 100) throw new Error('worker did not start: ' + log.slice(-400));
            await new Promise((r) => setTimeout(r, 100));
        }
        const generate = (body) => fetch(`http://127.0.0.1:${port}/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-worker-secret': SECRET }, body: JSON.stringify({ userId: 'u', projectId: 'p1', prompt: 'control my lights', ...body }) });
        const callbackUrl = `http://127.0.0.1:${api.port}/api/projects/p1/build-complete?ui=native`;
        const called = async () => { for (let i = 0; i < 600 && !apiCalls.length; i++) await new Promise((x) => setTimeout(x, 50)); assert.ok(apiCalls.length, 'no callback: ' + log.slice(-600)); return apiCalls[0]; };
        return await fn({ generate, callbackUrl, called, providerCalls, health: async () => (await fetch(`http://127.0.0.1:${port}/health`)).json(), log: () => log });
    } finally { child.kill(); p.srv.close(); api.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('worker, callback path: ask:true returns the question and no bundle, with one model call', async () => {
    await worker(ASK, async (w) => {
        assert.equal((await w.health()).askSupported, true);
        assert.equal((await w.generate({ ask: true, callbackUrl: w.callbackUrl, callbackSecret: 'cb' })).status, 202);
        const done = await w.called();
        assert.equal(done.status, 'question'); assert.equal(done.bundle, undefined); assert.equal(done.secret, 'cb'); assert.equal(done.question.options.length, 2);
        assert.equal(w.providerCalls.length, 1); assert.match(w.providerCalls[0].messages[1].content, /BUILD OR ASK/);
        await new Promise((r) => setTimeout(r, 100)); assert.match(w.log(), /"result":"ok"[^\n]*"asked":true|"asked":true[^\n]*"result":"ok"/);
    });
});

test('worker, stream path: a question event; without ask the old rules are sent', async () => {
    await worker(ASK, async (w) => {
        const text = await (await w.generate({ ask: true, stream: true })).text();
        const events = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
        assert.equal(events.at(-1).type, 'question'); assert.equal(events.some((e) => e.type === 'result' || e.type === 'error'), false);
    });
    await worker(FILE, async (w) => {
        await w.generate({ callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        assert.equal((await w.called()).status, 'ready');
        assert.doesNotMatch(w.providerCalls[0].messages[1].content, /BUILD OR ASK/); assert.match(w.providerCalls[0].messages[1].content, /never ask the user questions/);
    });
});

test('a reference picture and a question go together, and a refused picture does not drop the permission to ask', async () => {
    const image = { dataUrl: 'data:image/png;base64,QUJD' };
    const calls = [];
    const llm = { isOpen: () => false, chat: async ({ messages }) => { calls.push(messages); if (calls.length === 1) throw Object.assign(new Error('HTTP 400'), { status: 400 }); return { text: ASK, costUsd: 0 }; } };
    const r = await generateApp({ prompt: 'x', llm, models: ['a'], rules: 'RULES', ask: true, image, visionModels: new Set(['a']) });
    assert.ok(r.question); assert.equal(r.imageUsed, false);
    assert.match(calls[0][1].content[0].text, /BUILD OR ASK/); assert.match(calls[1][1].content, /BUILD OR ASK/);
});
