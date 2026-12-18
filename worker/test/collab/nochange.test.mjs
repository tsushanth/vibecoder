// A change that needs no change is said in words, not reported as a failure. Only when the API says it can pass that on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NOCHANGE_AGAIN, NOCHANGE_RULES, parseNoChange } from '../../lib/collab.js';
import { buildMessages, generateApp } from '../../lib/generate.js';
import { APP, FILE, worker } from './harness.mjs';

const SAME = '<nochange>\n{"text":"There is already a Reset button under the count. Nothing was changed."}\n</nochange>';
const NOTES_ONLY = '<notes>\n{"language":"English","changed":"No changes were needed: the Reset button is already there.","unchecked":"u","next":"n"}\n</notes>';
const run = (replies, extra = {}) => {
    const calls = [];
    const llm = { isOpen: () => false, chat: async ({ model, messages }) => { calls.push({ model, last: messages.at(-1).content }); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0.001 }; } };
    return generateApp({ kind: 'tweak', prompt: 'add a reset button if there is none', existing: { 'index.html': APP }, rules: 'R', models: ['a', 'b', 'c'], llm, nochange: true, notes: true, ...extra }).then((r) => ({ r, calls }));
};

test('off, and for a new app: prompts are what they were', () => {
    const change = { rules: 'R', kind: 'tweak', prompt: 'x', existing: { 'index.html': APP } };
    assert.deepEqual(buildMessages({ ...change, nochange: false }), buildMessages(change));
    assert.deepEqual(buildMessages({ rules: 'R', prompt: 'x', nochange: true }), buildMessages({ rules: 'R', prompt: 'x' }));
    assert.ok(buildMessages({ ...change, nochange: true, notes: true })[1].content.endsWith(NOCHANGE_RULES));
});

test('off: the same reply is a failure as before', async () => {
    const { r } = await run([SAME], { nochange: false });
    assert.equal(r.ok, false); assert.equal(r.cause, 'declined_text');
});

test('on: one call, words, no files', async () => {
    const { r, calls } = await run([SAME]);
    assert.equal(r.ok, true); assert.equal(r.nothingChanged, true); assert.equal(r.files, undefined); assert.equal(calls.length, 1);
    assert.match(r.reply, /already a Reset button/);
});

test('notes and no files: the same model is asked once what it meant', async () => {
    const { r, calls } = await run([NOTES_ONLY, SAME]);
    assert.equal(r.nothingChanged, true); assert.deepEqual(calls.map((c) => c.model), ['a', 'a']); assert.equal(calls[1].last, NOCHANGE_AGAIN);
});

test('a block in another shape is read, and an empty one takes the words of the notes', async () => {
    for (const [block, said] of [['<nochange>\n{"reason":"It is already there."}\n</nochange>', /^It is already there\.$/], ['<nochange>\nThe button is already there.\n</nochange>', /^The button is already there\.$/], ['<nochange>\n</nochange>', /^No changes were needed/]]) {
        const { r } = await run([NOTES_ONLY, block]);
        assert.equal(r.nothingChanged, true, block); assert.match(r.reply, said);
    }
});

test('asked again, the model may still make the change', async () => {
    const { r, calls } = await run([NOTES_ONLY, FILE]);
    assert.ok(r.files['index.html']); assert.equal(r.nothingChanged, undefined); assert.equal(calls.length, 2);
});

test('real failures stay failures: plain words, notes twice, an empty block with nothing said', async () => {
    for (const replies of [['I cannot help with that.'], [NOTES_ONLY], ['<nochange></nochange>']]) {
        const { r } = await run(replies);
        assert.equal(r.ok, false, replies[0]); assert.equal(r.cause, 'declined_text');
    }
});

test('a repair of broken files never turns into "nothing to change"', async () => {
    const broken = '<file path="index.html">\nshort\n</file>';
    const { r } = await run([broken, SAME, broken, SAME, broken, SAME]);
    assert.equal(r.ok, false); assert.equal(r.nothingChanged, undefined); assert.equal(r.reply, undefined);
});

test('files win over a block, and a block inside a file is the app\'s own text', () => {
    assert.equal(parseNoChange(`${SAME}\n${FILE}`), null);
    assert.equal(parseNoChange('no block here'), null);
});

test('files sent back unchanged are marked as such', async () => {
    const { r } = await run([FILE]);
    assert.equal(r.unchanged, true);
    const other = await run([FILE.replace('<title>t</title>', '<title>u</title>')]);
    assert.equal(other.r.unchanged, undefined);
});

test('worker: a change that needs none comes back as words on the stream; health says it can', async () => {
    await worker(SAME, async (w) => {
        assert.equal((await w.health()).noChangeSupported, true);
    });
    const server = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
    assert.match(server, /nochange: req\.body\.nochange === true/);
    assert.match(server, /type: 'reply', reply: result\.reply, \.\.\.\(result\.nothingChanged && \{ nothingChanged: true \}\)/);
});
