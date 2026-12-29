// "Go ahead with the best default" (body.bestDefault === true from the API): nothing is asked before a build or change, and the
// model's assumption comes back in the notes ("changed" and "assumed").
import test from 'node:test';
import assert from 'node:assert/strict';
import { BEST_DEFAULT_DIAGNOSE_RULE, BEST_DEFAULT_NOTES_RULE, BEST_DEFAULT_RULES, DIAGNOSE_ASK_RULE, parseNotes, withBestDefault } from '../../lib/collab.js';
import { buildMessages, generateApp } from '../../lib/generate.js';
import { runToolLoop } from '../../lib/toolloop.js';
import { APP, FILE, worker } from './harness.mjs';

const ASK = '<ask>\n{"question":"Which shop?","options":[{"label":"A","result":"a"},{"label":"B","result":"b"}]}\n</ask>';
const NOTES = '<notes>\n{"language":"English","changed":"I took this to mean a hair salon. It lists services.","unchecked":"Try it.","next":"Add prices.","assumed":"I took this to mean a hair salon."}\n</notes>';
const run = (replies, extra = {}) => { const calls = []; return generateApp({ prompt: 'a salon page', rules: 'R', models: ['a', 'b'], llm: { isOpen: () => false, chat: async ({ messages }) => { calls.push(messages); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0.001 }; } }, ...extra }).then((r) => ({ r, calls })); };

test('off: prompts are exactly as before', () => {
    const base = { rules: 'R', prompt: 'x', kind: 'tweak', existing: { 'index.html': APP }, diagnose: [], answer: true };
    assert.deepEqual(buildMessages({ ...base, bestDefault: false }), buildMessages(base));
    assert.equal(withBestDefault('R', false), 'R');
    assert.ok(buildMessages(base)[1].content.includes(DIAGNOSE_ASK_RULE));
});

test('on: a vague problem report gets the most likely fix rule instead of a question back', () => {
    const text = buildMessages({ rules: 'R', prompt: 'fix it', kind: 'tweak', existing: { 'index.html': APP }, diagnose: [], answer: true, bestDefault: true })[1].content;
    assert.ok(text.includes(BEST_DEFAULT_DIAGNOSE_RULE));
    assert.ok(!text.includes(DIAGNOSE_ASK_RULE));
    assert.ok(withBestDefault('R', true).endsWith(BEST_DEFAULT_RULES));
});

test('on: a new build never comes back as a question, even when asking was requested', async () => {
    const { r, calls } = await run([ASK, FILE], { ask: true, bestDefault: true });
    assert.equal(r.question, undefined);
    assert.ok(!calls[0][1].content.includes('BUILD OR ASK'), 'the ask rules are not sent');
    // the ask block is not read as a question, so the reply has no files and the next model builds
    assert.ok(r.files['index.html']);
});

test('the assumption is read from the notes', () => {
    const n = parseNotes(`${FILE}\n${NOTES}`);
    assert.equal(n.assumed, 'I took this to mean a hair salon.');
    assert.match(n.changed, /^I took this to mean/);
});

test('tool loop: the same rule replaces the question for a vague problem report', async () => {
    let first = null;
    const llm = { isOpen: () => false, chat: async ({ messages }) => { first ??= messages; return { text: '<reply>{"text":"no fault"}</reply>', costUsd: 0 }; } };
    await runToolLoop({ prompt: 'fix it', existing: { 'index.html': APP }, llm, rules: 'R', check: async () => ({ ok: true }), answer: true, diagnose: [], bestDefault: true }).catch(() => {});
    const all = JSON.stringify(first);
    assert.ok(all.includes('do not ask what they pressed'));
    assert.ok(!all.includes('asking what they pressed and what they saw'));
});

test('worker: bestDefault adds the rules, never asks (slots included), and passes the assumption on in the notes', async () => {
    await worker([`${FILE}\n${NOTES}`], async (w) => {
        assert.equal((await w.health()).bestDefaultSupported, true);
        await w.generate({ prompt: 'a poll for my team', ask: true, notes: true, bestDefault: true, callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        const done = await w.called();
        assert.notEqual(done.status, 'question');
        assert.ok(done.bundle, 'built');
        assert.equal(done.notes?.assumed, 'I took this to mean a hair salon.');
        const sys = w.providerCalls[0].messages[0].content;
        assert.ok(sys.includes('GO AHEAD WITH THE BEST DEFAULT'));
    }, { APP_SLOTS_ENABLED: 'true' });
});

test('with notes, the "assumed" instruction sits right after the notes rules (new build and change); never without bestDefault', () => {
    for (const extra of [{}, { kind: 'tweak', existing: { 'index.html': APP } }]) {
        const on = buildMessages({ rules: 'R', prompt: 'x', notes: true, bestDefault: true, ...extra })[1].content;
        const at = on.indexOf(BEST_DEFAULT_NOTES_RULE);
        assert.ok(at > on.indexOf('"next": one sensible next step'), 'after the notes keys');
        const off = buildMessages({ rules: 'R', prompt: 'x', notes: true, ...extra })[1].content;
        assert.ok(!off.includes(BEST_DEFAULT_NOTES_RULE));
        assert.ok(!buildMessages({ rules: 'R', prompt: 'x', bestDefault: true, ...extra })[1].content.includes(BEST_DEFAULT_NOTES_RULE), 'not without notes');
    }
});
