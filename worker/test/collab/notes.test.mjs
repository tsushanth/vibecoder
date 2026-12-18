// After a build or change: what changed, what was not checked, a next step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTES_EDIT_RULE, NOTES_RULES, parseNotes } from '../../lib/collab.js';
import { buildMessages, generateApp } from '../../lib/generate.js';
import { APP, FILE, worker } from './harness.mjs';

const NOTES = { changed: 'A page with one button.', unchecked: 'Not tried yet: press the button.', next: 'Ask for a second button.' };
const BLOCK = `<notes>\n${JSON.stringify(NOTES)}\n</notes>`;
const run = (replies, extra = {}) => { const calls = []; return generateApp({ prompt: 'x', rules: 'R', models: ['a'], llm: { isOpen: () => false, chat: async ({ messages }) => { calls.push(structuredClone(messages)); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0.001 }; } }, ...extra }).then((r) => ({ r, calls })); };

test('off: prompts are what they were and a notes block is ignored', async () => {
    assert.deepEqual(buildMessages({ rules: 'R', prompt: 'x', notes: false }), buildMessages({ rules: 'R', prompt: 'x' }));
    const { r } = await run([`${FILE}\n${BLOCK}`]);
    assert.equal(r.ok, true); assert.equal(r.notes, undefined);
});

test('on: the rules are last, and the notes come with the app', async () => {
    assert.ok(buildMessages({ rules: 'R', prompt: 'x', notes: true, honest: true, screen: true })[1].content.endsWith(NOTES_RULES));
    const { r } = await run([`${FILE}\n${BLOCK}`], { notes: true });
    assert.deepEqual(r.notes, NOTES); assert.deepEqual(Object.keys(r.files), ['index.html']);
    assert.equal((await run([FILE], { notes: true })).r.notes, undefined, 'a build without them is still a build');
});

test('notes inside an app file are the app\'s own text', () => {
    assert.equal(parseNotes(`<file path="index.html">\n${BLOCK}\n</file>`), null);
    assert.equal(parseNotes('<notes>broken'), null);
});

test('a repair is asked to describe the corrected project; its notes win, else the earlier ones stay', async () => {
    const short = '<file path="index.html">\nshort\n</file>';
    const second = await run([`${short}\n${BLOCK}`, `${FILE}\n<notes>{"changed":"Fixed."}</notes>`], { notes: true });
    assert.deepEqual(second.r.notes, { changed: 'Fixed.' }); assert.match(second.calls[1].at(-1).content, /<notes> block again/);
    assert.deepEqual((await run([`${short}\n${BLOCK}`, FILE], { notes: true })).r.notes, NOTES);
});

test('an edit that left the files as they were is not described as a change', async () => {
    const { r } = await run([`${FILE}\n${BLOCK}`], { notes: true, kind: 'tweak', existing: { 'index.html': APP } });
    assert.equal(r.notes.changed, undefined); assert.equal(r.notes.unchanged, true); assert.equal(r.notes.unchecked, NOTES.unchecked);
});

test('worker: notes travel with the callback and the stream result only when asked', async () => {
    await worker(`${FILE}\n${BLOCK}`, async (w) => {
        await w.generate({ notes: true, callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        const done = await w.called();
        assert.deepEqual(done.notes, NOTES);
    });
    await worker(`${FILE}\n${BLOCK}`, async (w) => {
        const text = await (await w.generate({ notes: true, stream: true })).text();
        assert.match(text, /"notes":\{"changed"/);
        assert.doesNotMatch(await (await w.generate({ stream: true })).text(), /"notes"/);
    });
});

test('a change is described as a change, not as the whole app', () => {
    const a = { rules: 'R', prompt: 'x', notes: true };
    assert.ok(!buildMessages(a)[1].content.includes(NOTES_EDIT_RULE));
    assert.ok(buildMessages({ ...a, kind: 'tweak', existing: {} })[1].content.includes(`${NOTES_RULES}\n${NOTES_EDIT_RULE}`));
});

// 18 Dec phone check: "What it does" said "Votes are stored in the shared guest table". The notes rule names the inside words to avoid.
test('the notes rule asks for what people see, not the platform words', () => {
    for (const w of ['table', 'guest', 'inbox', 'public_read', 'vibe.db', 'database']) assert.ok(NOTES_RULES.includes(w), w);
    assert.match(NOTES_RULES, /everyone with the link sees/);
});
