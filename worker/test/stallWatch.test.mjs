// Stall watch (lib/llm.js stallWatch): a watched call is streamed; one that sends nothing for firstMs, or stops for idleMs mid-reply,
// is dropped and asked again at once, then the caller moves on. No model is called: fetch is faked, and the client's clock runs
// 1000x faster than real time so the 45 s / 30 s limits pass in milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenRouterClient, OpenAIDirectClient, ModelRouter, stallWatch, STALL_DEFAULTS } from '../lib/llm.js';
import { generateApp } from '../lib/generate.js';
import { speedSummary } from '../lib/speed.js';

const fastClock = () => { const t0 = Date.now(); return () => (Date.now() - t0) * 1000; };
const enc = new TextEncoder();
const sse = (o) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// One streamed reply. plan: list of { wait?: realMs, chunk?: object | string(raw line) }; hang: never end after the plan.
function streamResponse(plan, { hang = false, signal } = {}) {
    const body = new ReadableStream({
        async start(ctrl) {
            const onAbort = () => { try { ctrl.error(Object.assign(new Error('aborted'), { name: 'AbortError' })); } catch { /* closed */ } };
            signal?.addEventListener('abort', onAbort);
            for (const step of plan) {
                if (step.wait) await wait(step.wait);
                if (signal?.aborted) return;
                if (typeof step.chunk === 'string') ctrl.enqueue(enc.encode(step.chunk));
                else if (step.chunk) ctrl.enqueue(sse(step.chunk));
            }
            if (!hang) { ctrl.enqueue(enc.encode('data: [DONE]\n\n')); ctrl.close(); }
        },
    });
    return { ok: true, status: 200, body, text: async () => '' };
}
const words = (t) => ({ choices: [{ delta: { content: t } }] });
const done = (usage) => ({ choices: [{ delta: {}, finish_reason: 'stop' }], usage });

function fakeFetch(replies) {
    const bodies = [];
    const fetchImpl = async (_url, opts) => {
        bodies.push(JSON.parse(opts.body));
        const r = replies[Math.min(bodies.length - 1, replies.length - 1)];
        return r(opts.signal);
    };
    return { fetchImpl, bodies };
}
const client = (fetchImpl, Cls = OpenRouterClient) => new Cls({ apiKey: 'k', fetchImpl, now: fastClock(), sleep: async () => {} });

test('stallWatch: off without a watch, defaults for bad values', () => {
    assert.equal(stallWatch(null), null);
    assert.deepEqual(stallWatch({}), STALL_DEFAULTS);
    assert.deepEqual(stallWatch({ firstMs: NaN, idleMs: 1, retries: 9 }), STALL_DEFAULTS);
    assert.equal(stallWatch({ firstMs: 60000 }).firstMs, 60000);
});

test('a watched call is streamed and read into the same reply as before, with when its first data came', async () => {
    const { fetchImpl, bodies } = fakeFetch([(signal) => streamResponse([
        { chunk: ': OPENROUTER PROCESSING\n\n' }, { wait: 5, chunk: { choices: [{ delta: { role: 'assistant', reasoning: 'hm' } }] } },
        { chunk: words('Hello ') }, { chunk: words('there') }, { chunk: done({ prompt_tokens: 10, completion_tokens: 3, cost: 0.002 }) },
    ], { signal })]);
    const c = client(fetchImpl);
    const r = await c.chat({ model: 'm', messages: [], watch: {} });
    assert.equal(r.text, 'Hello there');
    assert.equal(r.finish, 'stop');
    assert.equal(r.costUsd, 0.002);
    assert.equal(r.usage.completion_tokens, 3);
    assert.equal(bodies[0].stream, true);
    assert.equal('stream_options' in bodies[0], false, 'OpenRouter reports usage through usage.include');
    assert.ok(r.stream.firstMs > 0 && r.stream.stalls === 0);
});

test('without a watch nothing changes: not streamed, whole reply parsed', async () => {
    const bodies = [];
    const fetchImpl = async (_u, opts) => { bodies.push(JSON.parse(opts.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }], usage: {} }) }; };
    const r = await client(fetchImpl).chat({ model: 'm', messages: [] });
    assert.equal(r.text, 'hi');
    assert.equal('stream' in bodies[0], false);
    assert.equal('stream' in r, false);
});

test('OpenAI direct asks for usage in the stream and prices it', async () => {
    const { fetchImpl, bodies } = fakeFetch([(signal) => streamResponse([{ chunk: words('ok') }, { chunk: { choices: [], usage: { prompt_tokens: 100000, completion_tokens: 0 } } }], { signal })]);
    const r = await client(fetchImpl, OpenAIDirectClient).chat({ model: 'gpt-5.6-luna', messages: [], watch: {} });
    assert.deepEqual(bodies[0].stream_options, { include_usage: true });
    assert.equal(r.text, 'ok');
    assert.ok(Math.abs(r.costUsd - 0.02) < 1e-9);
});

test('a call that sends nothing for 45 s is dropped and asked again at once; the second answers', async () => {
    const { fetchImpl, bodies } = fakeFetch([
        (signal) => streamResponse([], { hang: true, signal }),
        (signal) => streamResponse([{ chunk: words('fine') }, { chunk: done({}) }], { signal }),
    ]);
    const c = client(fetchImpl);
    const t = Date.now();
    const r = await c.chat({ model: 'm', messages: [], watch: {}, retryTimeouts: false, maxAttempts: 1 });
    assert.equal(r.text, 'fine');
    assert.equal(bodies.length, 2, 'asked again even with one try and no timeout retries');
    assert.equal(r.stream.stalls, 1);
    assert.ok(Date.now() - t < 2000, 'about 45 ms of fast-clock time, not 150 s');
});

test('a call that stops mid-reply for 30 s counts as stalled too', async () => {
    const { fetchImpl } = fakeFetch([
        (signal) => streamResponse([{ chunk: words('half') }], { hang: true, signal }),
        (signal) => streamResponse([{ chunk: words('whole') }, { chunk: done({}) }], { signal }),
    ]);
    const r = await client(fetchImpl).chat({ model: 'm', messages: [], watch: {}, maxAttempts: 1 });
    assert.equal(r.text, 'whole', 'the half reply is thrown away, not kept');
    assert.equal(r.stream.stalls, 1);
});

test('a slow but steady reply is never cut: data every 20 s keeps it going past 45 s', async () => {
    const steps = []; for (let i = 0; i < 5; i++) steps.push({ wait: 20, chunk: words(`${i}`) }); // 20 ms real = 20 s on the client clock
    steps.push({ chunk: done({}) });
    const { fetchImpl, bodies } = fakeFetch([(signal) => streamResponse(steps, { signal })]);
    const r = await client(fetchImpl).chat({ model: 'm', messages: [], watch: {} });
    assert.equal(r.text, '01234');
    assert.equal(bodies.length, 1);
    assert.equal(r.stream.stalls, 0);
});

test('stalled twice: the error says so and the caller moves on (breaker counted once)', async () => {
    const { fetchImpl, bodies } = fakeFetch([(signal) => streamResponse([], { hang: true, signal })]);
    const c = client(fetchImpl);
    await assert.rejects(c.chat({ model: 'm', messages: [], watch: {}, maxAttempts: 1, retryTimeouts: false }), (e) => e.stall === 'first' && e.stalls === 2 && /stalled/.test(e.message));
    assert.equal(bodies.length, 2);
});

test('no stall retry is started when the rest of the build would not fit', async () => {
    const { fetchImpl, bodies } = fakeFetch([(signal) => streamResponse([], { hang: true, signal })]);
    const now = fastClock();
    const c = new OpenRouterClient({ apiKey: 'k', fetchImpl, now, sleep: async () => {} });
    await assert.rejects(c.chat({ model: 'm', messages: [], watch: {}, maxAttempts: 1, deadline: now() + 50000 }), (e) => e.stalls === 1);
    assert.equal(bodies.length, 1);
});

test('an error event mid-stream is a retryable provider error', async () => {
    const { fetchImpl, bodies } = fakeFetch([
        (signal) => streamResponse([{ chunk: { error: { message: 'overloaded', code: 502 } } }], { signal }),
        (signal) => streamResponse([{ chunk: words('ok') }, { chunk: done({}) }], { signal }),
    ]);
    const r = await client(fetchImpl).chat({ model: 'm', messages: [], watch: {}, maxAttempts: 2 });
    assert.equal(r.text, 'ok');
    assert.equal(bodies.length, 2);
});

test('the router logs first-data time and stalls; the speed summary adds them up', async () => {
    const { fetchImpl } = fakeFetch([
        (signal) => streamResponse([], { hang: true, signal }),
        (signal) => streamResponse([{ chunk: words('fine') }, { chunk: done({ prompt_tokens: 5, completion_tokens: 1 }) }], { signal }),
    ]);
    const lines = [];
    const router = new ModelRouter({ openrouter: client(fetchImpl), onCall: (l) => lines.push(l) });
    await router.chat({ model: 'x/y', messages: [], watch: {}, maxAttempts: 1 });
    assert.equal(lines[0].stalls, 1);
    assert.ok(Number.isFinite(lines[0].firstMs));
    const s = speedSummary(lines);
    assert.equal(s.stalls, 1);
    assert.ok(Number.isFinite(s.firstByteMs));
});

test('generateApp sends the watch with every call of a change, and none without it', async () => {
    const HTML = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body><p id="o">x</p></body></html>';
    const calls = [];
    const llm = { isOpen: () => false, chat: async (a) => { calls.push(a); return { text: `<edit path="index.html">\n<find>\n>x<\n</find>\n<replace>\n>y<\n</replace>\n</edit>`, costUsd: 0 }; } };
    const watch = stallWatch({});
    await generateApp({ kind: 'tweak', prompt: 'p', existing: { 'index.html': HTML }, rules: 'R', models: ['a'], llm, edits: true, watch });
    assert.deepEqual(calls[0].watch, watch);
    calls.length = 0;
    await generateApp({ kind: 'tweak', prompt: 'p', existing: { 'index.html': HTML }, rules: 'R', models: ['a'], llm, edits: true });
    assert.equal('watch' in calls[0], false);
});

test('a watched call that fails says where it was: first data, first words, and how long it had been quiet', async () => {
    const { fetchImpl } = fakeFetch([(signal) => streamResponse([{ chunk: words('half') }], { hang: true, signal })]);
    const c = client(fetchImpl);
    await assert.rejects(c.chat({ model: 'm', messages: [], watch: { idleMs: 140000, firstMs: 140000 }, timeoutMs: 60, maxAttempts: 1, retryTimeouts: false }),
        (e) => e.message === 'timeout' && Number.isFinite(e.stream.firstMs) && Number.isFinite(e.stream.contentMs) && e.stream.quietMs > 0);
});

test('a new build sends the watch with its calls too', async () => {
    const calls = [];
    const page = '<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body><p>hi</p></body></html>';
    const llm = { isOpen: () => false, chat: async (a) => { calls.push(a); return { text: `<file path="index.html">\n${page}\n</file>`, costUsd: 0 }; } };
    const watch = stallWatch({});
    await generateApp({ kind: 'generate', prompt: 'p', rules: 'R', models: ['a'], llm, watch });
    assert.deepEqual(calls[0].watch, watch);
    assert.equal('extra' in calls[0], false, 'no reasoning effort on a new build');
});
