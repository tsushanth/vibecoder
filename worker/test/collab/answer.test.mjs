// A greeting or a question gets words, not an app; only when the API says the client can show them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_RULES, parseReply } from '../../lib/collab.js';
import { buildMessages, generateApp } from '../../lib/generate.js';
import { APP, FILE, worker } from './harness.mjs';

const REPLY = '<reply>\n{"text":"I make web apps. What shall I build? http://x.test"}\n</reply>';
const run = (replies, extra = {}) => { const calls = []; return generateApp({ prompt: 'hi', rules: 'R', models: ['a', 'b'], llm: { isOpen: () => false, chat: async () => { calls.push(1); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0.001 }; } }, ...extra }).then((r) => ({ r, calls })); };

test('off: prompts are what they were, and a reply from the model is a refusal as before', async () => {
    assert.deepEqual(buildMessages({ rules: 'R', prompt: 'x', answer: false }), buildMessages({ rules: 'R', prompt: 'x' }));
    const { r } = await run([REPLY, FILE]);
    assert.equal(r.reply, undefined); assert.equal(r.model, 'b');
});

test('on: one call, words and no files, for a new app and for a change', async () => {
    assert.ok(buildMessages({ rules: 'R', prompt: 'x', answer: true, ask: true })[1].content.endsWith(ANSWER_RULES));
    for (const extra of [{}, { kind: 'tweak', existing: { 'index.html': APP } }]) {
        const { r, calls } = await run([REPLY], { answer: true, ...extra });
        assert.equal(r.reply, 'I make web apps. What shall I build?'); assert.equal(r.files, undefined); assert.equal(calls.length, 1);
    }
});

test('files win over a reply block, and a block inside a file is the app\'s own text', async () => {
    const { r } = await run([`${REPLY}\n${FILE}`], { answer: true });
    assert.ok(r.files['index.html']); assert.equal(r.reply, undefined);
    assert.equal(parseReply(`<file path="a.html">\n${REPLY}\n</file>`), null);
    assert.equal(parseReply('<reply>nonsense</reply>'), null);
});

test('worker: a reply goes back on the callback, and on a stream, with no bundle', async () => {
    await worker(REPLY, async (w) => {
        await w.generate({ answer: true, callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        const done = await w.called();
        assert.equal(done.status, 'reply'); assert.equal(done.bundle, undefined); assert.match(done.reply, /web apps/);
        const text = await (await w.generate({ answer: true, stream: true })).text();
        assert.match(text, /"type":"reply"/); assert.doesNotMatch(text, /"type":"(result|error)"/);
    });
});

test('with a reply allowed, a message about an app is not presented as a change order', () => {
    const a = { rules: 'R', kind: 'tweak', prompt: 'how do I share this?', existing: { 'index.html': APP } };
    assert.match(buildMessages(a)[1].content, /^A user wants this change/);
    assert.match(buildMessages({ ...a, answer: true })[1].content, /^The maker of the existing web application below sent this message: "how do I share this\?"/);
});
