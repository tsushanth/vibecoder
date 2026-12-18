// Next-step suggestions: chosen from what the app is and has, never from a model; off unless the switch and the request both say so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { IDEAS, MAX_NEXT_STEPS, kindOf, nextStepsFor, nextStepsOn, suggestNextSteps, summaryFromNotes } from '../../lib/nextsteps.js';
import { APP, worker } from './harness.mjs';

const page = (body, css = '', script = '') => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${css}</style></head><body>${body}<script>${script}</script></body></html>`;
const ids = (files, request) => suggestNextSteps({ files, request }).map((s) => s.id);

test('the list is closed and pinned: clients hold the same sentence for each id (Android nxt_idea_<id>, web create.nextSteps.ideas.<id>)', () => {
    assert.deepEqual(Object.keys(IDEAS), ['dark_mode', 'save_here', 'export_csv', 'chart', 'search', 'edit_delete', 'categories', 'stats', 'goal', 'sound', 'best_score', 'levels', 'touch_controls', 'pause', 'share', 'mobile', 'animations', 'print', 'undo', 'settings', 'contact', 'faq', 'colors', 'reset', 'quiz_more']);
    assert.equal(IDEAS.dark_mode.text, 'Add a dark mode with a switch that remembers my choice');
    assert.equal(IDEAS.export_csv.text, 'Let me export my entries to a CSV file');
    assert.equal(IDEAS.quiz_more.text, 'Add more questions and a final score screen');
});

test('nothing the product cannot do, and no promise about money, in any idea', () => {
    const banned = /\b(pay|payment|stripe|checkout|subscri|ios|iphone|app ?store|play ?store|notif|push|remind|sms|text message|sign.?in|log.?in|account|sync|cloud|server|database|backend|real-?time|live data|api|shell|earn|money|revenue|profit|sell|ads?\b|\$)/i;
    for (const [id, i] of Object.entries(IDEAS)) {
        assert.doesNotMatch(`${i.label} ${i.text}`, banned, id);
        assert.ok(i.text.length <= 80 && i.label.length <= 40, id);
        assert.ok(!/https?:|[<>]/.test(i.text + i.label), id);
    }
});

test('a budget tracker is offered a chart, an export and categories (not what it already has)', () => {
    const files = { 'index.html': page('<h1>Budget</h1><input id="amount"><ul id="expenses"></ul>', 'body{background:#fff}', 'const x=[];') };
    assert.deepEqual(ids(files, 'a budget tracker for my expenses'), ['chart', 'export_csv', 'categories']);
    const withChart = { 'index.html': page('<canvas id="chart"></canvas>', '', 'new Chart(document.getElementById("chart"))') };
    assert.ok(!ids(withChart, 'a budget tracker').includes('chart'));
});

test('a game gets game ideas; a dark page is not offered a dark mode; touch controls are skipped when present', () => {
    const game = { 'index.html': page('<canvas id="c"></canvas>', 'body{background:#101018}', 'let score=0;document.addEventListener("keydown",()=>{});requestAnimationFrame(f)') };
    const got = ids(game, 'a snake game');
    assert.equal(got.length, 3);
    assert.ok(got.includes('best_score') && !got.includes('dark_mode'));
    const touch = { 'index.html': page('<canvas></canvas>', '', 'ontouchstart=1;let score=0;requestAnimationFrame(f);keydown') };
    assert.ok(!ids(touch, 'a game').includes('touch_controls'));
});

test('a light page without a dark mode is offered one; an app that already has one is not', () => {
    const plain = { 'index.html': page('<h1>Hi</h1>', 'body{background:#fafafa;color:#111}') };
    assert.ok(ids(plain, 'a calculator').includes('dark_mode'));
    const dark = { 'index.html': page('<h1>Hi</h1>', '@media (prefers-color-scheme: dark){body{background:#000}}body{background:#fff}') };
    assert.ok(!ids(dark, 'a calculator').includes('dark_mode'));
});

test('what the person just asked for is not suggested back', () => {
    const files = { 'index.html': page('<h1>Habits</h1>', 'body{background:#fff}') };
    assert.ok(ids(files, 'a habit tracker').includes('stats'));
    assert.ok(!ids(files, 'Add a dark mode and show my streaks').includes('dark_mode'));
    assert.ok(!ids(files, 'Add a dark mode and show my streaks').includes('stats'));
});

test('the platform files are not read as the app: a sign-in call inside vibe.js does not hide anything', () => {
    const files = { 'index.html': page('<h1>x</h1>'), 'vibe.js': 'localStorage dark-mode chart export search', 'vendor/x.js': 'localStorage' };
    const got = ids(files, 'a todo list');
    assert.ok(got.includes('save_here'));
});

test('at most 3, ids are unique and known, no files or an empty app give none, and it never throws', () => {
    for (const request of ['a snake game', 'a quiz', 'a pomodoro timer', 'a bakery website', 'a unit converter', 'something', 'budget', 'a habit tracker']) {
        const got = suggestNextSteps({ files: { 'index.html': page('<h1>x</h1>') }, request });
        assert.ok(got.length >= 1 && got.length <= MAX_NEXT_STEPS, request);
        assert.equal(new Set(got.map((g) => g.id)).size, got.length);
        for (const g of got) { assert.ok(IDEAS[g.id]); assert.equal(g.prompt, IDEAS[g.id].text); assert.equal(g.label, IDEAS[g.id].label); }
    }
    assert.deepEqual(suggestNextSteps({ files: {} }), []);
    assert.deepEqual(suggestNextSteps({ files: { 'index.html': '   ' } }), []);
    assert.deepEqual(suggestNextSteps({}), []);
    assert.deepEqual(nextStepsFor({ on: true, requested: true, files: { 'index.html': 5 } }), {});
    assert.deepEqual(nextStepsFor({ on: true, requested: true, files: null }), {});
});

test('kinds are told apart', () => {
    assert.equal(kindOf('a quiz about space', ''), 'quiz');
    assert.equal(kindOf('make the button bigger', 'requestanimationframe score'), 'game');
    assert.equal(kindOf('hello', ''), 'other');
    assert.equal(kindOf('a landing page for my salon', ''), 'site');
});

test('summary: first sentence of what changed and of what was not checked; none for an unchanged edit', () => {
    assert.equal(summaryFromNotes({ changed: 'Added a chart. It uses your entries.', unchecked: 'Not tried yet: open the chart. Then try more.' }), 'Added a chart. Not tried yet: open the chart.');
    assert.equal(summaryFromNotes({ changed: 'x', unchanged: true }), undefined);
    assert.equal(summaryFromNotes(null), undefined);
    assert.ok(Array.from(summaryFromNotes({ changed: 'a'.repeat(400) })).length <= 240);
});

test('off unless the switch is exactly "true" and the request asks; a slow answer shows nothing', () => {
    const files = { 'index.html': page('<h1>x</h1>') };
    assert.equal(nextStepsOn({}), false); assert.equal(nextStepsOn({ NEXT_STEPS_ENABLED: '1' }), false); assert.equal(nextStepsOn({ NEXT_STEPS_ENABLED: 'true' }), true);
    assert.deepEqual(nextStepsFor({ on: false, requested: true, files }), {});
    assert.deepEqual(nextStepsFor({ on: true, requested: false, files }), {});
    assert.ok(nextStepsFor({ on: true, requested: true, files, request: 'a todo list' }).nextSteps.length >= 1);
    let t = 0; assert.deepEqual(nextStepsFor({ on: true, requested: true, files, now: () => (t += 1000) }), {});
});

const NOTES = '<notes>\n{"changed":"A page with one button.","unchecked":"Not tried yet.","next":"x"}\n</notes>';
const FILE = `<file path="index.html">\n${APP}\n</file>`;

test('worker health shows the switch; default off', async () => {
    await worker('x', async ({ health }) => { assert.equal((await health()).nextSteps, false); });
    await worker('x', async ({ health }) => { assert.equal((await health()).nextSteps, false); }, { NEXT_STEPS_ENABLED: '1' });
    await worker('x', async ({ health }) => { assert.equal((await health()).nextSteps, true); }, { NEXT_STEPS_ENABLED: 'true' });
});

test('worker: suggestions travel with the callback and the stream result only with the switch AND the request', async () => {
    const on = { NEXT_STEPS_ENABLED: 'true' };
    await worker(`${FILE}\n${NOTES}`, async (w) => {
        await w.generate({ notes: true, nextSteps: true, callbackUrl: w.callbackUrl, callbackSecret: 'cb' });
        const done = await w.called();
        assert.ok(done.nextSteps.length >= 1 && done.nextSteps.length <= 3);
        assert.deepEqual(Object.keys(done.nextSteps[0]).sort(), ['id', 'label', 'prompt']);
        assert.equal(done.summary, 'A page with one button. Not tried yet.');
    }, on);
    await worker(`${FILE}\n${NOTES}`, async (w) => {
        assert.match(await (await w.generate({ stream: true, nextSteps: true })).text(), /"nextSteps":\[\{"id"/);
        assert.doesNotMatch(await (await w.generate({ stream: true })).text(), /nextSteps/, 'the API did not ask');
    }, on);
    await worker(`${FILE}\n${NOTES}`, async (w) => {
        assert.doesNotMatch(await (await w.generate({ stream: true, nextSteps: true })).text(), /nextSteps|summary/, 'the switch is off');
    });
});

test('exclude: ideas already shown for the app are left out and the next ones fill the places', () => {
    const files = { 'index.html': '<html><head><meta name="viewport" content="width=device-width"></head><body><canvas></canvas><script src="g.js"></script></body></html>', 'g.js': 'requestAnimationFrame(loop); score++; lives--; document.addEventListener("keydown", f)' };
    const first = suggestNextSteps({ files, request: 'a snake game' }).map((i) => i.id);
    assert.equal(first.length, 3);
    const next = suggestNextSteps({ files, request: 'a snake game', exclude: first }).map((i) => i.id);
    assert.equal(next.length, 3); assert.ok(next.every((id) => !first.includes(id)));
    assert.deepEqual(suggestNextSteps({ files, request: 'a snake game', exclude: [] }).map((i) => i.id), first, 'an empty list changes nothing');
    assert.deepEqual(suggestNextSteps({ files, request: 'a snake game', exclude: Object.keys(IDEAS) }), []);
});
