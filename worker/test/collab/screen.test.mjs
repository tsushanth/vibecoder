// A broken value on screen (a timer reading NaN:NaN): found by the browser check, repaired once, never costing the person the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SCREEN_RULES } from '../../lib/collab.js';
import { buildMessages, generateApp } from '../../lib/generate.js';
import { fullChecks } from '../../lib/browsercheck.js';
import { APP, FILE, worker } from './harness.mjs';

const chrome = process.env.CHROME_PATH;
const page = (script) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title></head><body><button id="work">Focus</button><button id="reset">Reset</button><div id="o">25:00</div><p>${'x'.repeat(150)}</p><script>${script}</script></body></html>`;
// the defect seen on a phone: the mode is "work", the setting is saved as "focus"
const BROKEN = page(`const settings={focus:25};let mode='work';const show=(s)=>{document.getElementById('o').textContent=Math.floor(s/60)+':'+(s%60)};document.getElementById('work').onclick=()=>{show(settings[mode]*60)};document.getElementById('reset').onclick=()=>{document.getElementById('o').textContent='25:00'}`);
const FIXED = BROKEN.replace('settings[mode]*60', 'settings.focus*60');

test('switch off: prompts are what they were', () => {
    assert.deepEqual(buildMessages({ rules: 'R', prompt: 'x', screen: false }), buildMessages({ rules: 'R', prompt: 'x' }));
    for (const kind of ['generate', 'tweak']) assert.ok(buildMessages({ rules: 'R', kind, prompt: 'x', existing: {}, screen: true })[1].content.endsWith(SCREEN_RULES));
});

test('browser check: NaN shown after pressing a control is found, named, and marked soft; off it is not looked for', { skip: !chrome }, async () => {
    const r = await fullChecks({ 'index.html': BROKEN }, { screenValues: true });
    assert.equal(r.ok, false); assert.equal(r.soft, true); assert.match(r.problems[0], /NaN:NaN.*after pressing "Focus"/);
    assert.equal((await fullChecks({ 'index.html': BROKEN })).ok, true);
    assert.equal((await fullChecks({ 'index.html': FIXED }, { screenValues: true })).ok, true);
    assert.equal((await fullChecks({ 'index.html': page(`document.getElementById('o').textContent='NaNo writing month'`) }, { screenValues: true })).ok, true);
});

test('browser check: a real page error with a broken value stays a hard failure', { skip: !chrome }, async () => {
    const r = await fullChecks({ 'index.html': BROKEN.replace("document.getElementById('reset').onclick=()=>{", "document.getElementById('reset').onclick=()=>{missing();") }, { screenValues: true });
    assert.equal(r.ok, false); assert.notEqual(r.soft, true); assert.ok(r.problems.length >= 2);
});

const file = (html) => `<file path="index.html">\n${html}\n</file>`;
const soft = async (files) => (files['index.html'].includes('settings[mode]') ? { ok: false, soft: true, problems: ['the screen shows "NaN:NaN"'] } : files['index.html'].includes('HARD') ? { ok: false, problems: ['boom'] } : { ok: true });
const run = (replies, extra = {}) => { const calls = []; return generateApp({ prompt: 'timer', rules: 'R', models: ['a', 'b'], check: soft, llm: { isOpen: () => false, chat: async ({ messages }) => { calls.push(structuredClone(messages)); return { text: replies[Math.min(calls.length - 1, replies.length - 1)], costUsd: 0.001 }; } }, ...extra }).then((r) => ({ r, calls })); };

test('a broken value gets one repair; a good repair is delivered', async () => {
    const { r, calls } = await run([file(BROKEN), file(FIXED)]);
    assert.equal(r.ok, true); assert.equal(r.unresolved, undefined); assert.ok(r.files['index.html'].includes('settings.focus*60')); assert.match(calls[1].at(-1).content, /NaN:NaN/);
});

test('an unrepaired or worse repair still delivers the working draft, with no further model', async () => {
    for (const second of [file(BROKEN), file(`${BROKEN.replace('settings[mode]', 'x')}HARD`), 'sorry, no']) {
        const { r, calls } = await run([file(BROKEN), second]);
        assert.equal(r.ok, true, second.slice(0, 30)); assert.equal(r.model, 'a'); assert.equal(calls.length, 2); assert.equal(r.unresolved.length, 1); assert.ok(r.files['index.html'].includes('settings[mode]'));
    }
});

test('a safety finding is never excused as soft', async () => {
    const { r } = await run([file(BROKEN)], { scan: () => ({ ok: false, problems: ['hardcoded_secret'] }) });
    assert.equal(r.ok, false); assert.equal(r.cause, 'scan_failed');
});

test('worker: the switch is SCREEN_CHECKS_ENABLED=true', async () => {
    await worker(FILE, async (w) => {
        assert.equal((await w.health()).screenChecks, true);
        await w.generate({ callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        await w.called();
        assert.match(w.providerCalls[0].messages[1].content, /NO BROKEN VALUES ON SCREEN/);
    }, { SCREEN_CHECKS_ENABLED: 'true' });
    await worker(FILE, async (w) => { assert.equal((await w.health()).screenChecks, false); });
    assert.ok(APP);
});
