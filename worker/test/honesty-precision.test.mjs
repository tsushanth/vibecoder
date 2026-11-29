import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wilson, sample, rng, analyze, readBundles, readPrompts, format, GATES } from '../scripts/honesty-precision.mjs';
import { APPS, REAL } from './fixtures/honesty-apps.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/honesty-precision.mjs', import.meta.url));

test('wilson: known values and empty input', () => {
    assert.deepEqual(wilson(0, 0), { p: null, lo: null, hi: null });
    const w = wilson(9, 10);
    assert.ok(Math.abs(w.p - 0.9) < 1e-9 && w.lo > 0.55 && w.lo < 0.6 && w.hi > 0.97 && w.hi < 0.99, JSON.stringify(w));
    assert.ok(wilson(30, 30).lo > 0.88);
    assert.equal(wilson(0, 30).lo, 0);
});

test('sampling is deterministic for a seed, never longer than asked, and keeps every element once', () => {
    const list = Array.from({ length: 100 }, (_, i) => i);
    assert.deepEqual(sample(list, 10, 7), sample(list, 10, 7));
    assert.notDeepEqual(sample(list, 10, 7), sample(list, 10, 8));
    assert.equal(sample(list, 500, 1).length, 100);
    assert.equal(new Set(sample(list, 100, 3)).size, 100);
    const r = rng(1); assert.ok(r() >= 0 && r() < 1);
});

const bundles = { a: APPS.fake_login.files, b: APPS.mock_board.files, c: APPS.todo_local.files, d: { 'index.html': REAL.quiz_game }, e: APPS.good_vibe.files, f: { 'index.html': REAL.snake_username } };
const prompts = [
    { id: 'a', prompt: 'Todo app with login and saved tasks' }, { id: 'b', prompt: 'A community board where everyone can post messages' },
    { id: 'c', prompt: 'A simple todo list' }, { id: 'd', prompt: 'A quiz game' }, { id: 'e', prompt: 'Todo list with login' }, { id: 'f', prompt: 'Snake game' },
    { prompt: 'notes app, my notes available on all my devices' }, { prompt: 'a calculator that works on both my devices' }, { prompt: 'a high score table that all players share' }, { prompt: 'a timer' },
];

test('analyze: strata, flagged counts per id, the unlabelled report, the classifier share and the prompt flips', () => {
    const r = analyze({ bundles, prompts });
    assert.equal(r.bundles, 6); assert.equal(r.noPrompt, 0);
    assert.equal(r.classifier.asked, 3); assert.equal(r.classifier.notAsked, 3);
    assert.equal(r.findings['backend.fake_login|asked'].flagged, 1);
    assert.equal(r.findings['backend.mock_data_as_database|asked'].flagged, 2); // fake_login app carries a users array, the board a posts array
    assert.equal(r.findings['backend.localstorage_as_database|notAsked'].flagged, 2); // todo_local and snake
    assert.equal(r.findings['backend.fake_login|notAsked'].flagged, 0);
    assert.equal(r.findings['backend.fake_login|asked'].precision, null); // nothing labelled yet
    assert.equal(r.flips.benignPrompts, 7); // the six prompts above the classifier already reads as a backend are not benign; see below
    assert.deepEqual(r.flippedPrompts, ['notes app, my notes available on all my devices', 'a high score table that all players share']);
    assert.ok(/extended prompt terms: 2 of/.test(format(r)));
});

test('analyze: labels give precision with an interval and the gate result; flip labels give the false-flip rate', () => {
    const labels = { a: { 'backend.fake_login': true, 'backend.mock_data_as_database': true }, b: { 'backend.mock_data_as_database': false } };
    const r = analyze({ bundles, prompts, labels, flipLabels: { 1: true, 2: false } });
    const f = r.findings['backend.fake_login|asked'];
    assert.equal(f.labelled, 1); assert.equal(f.precision, 1); assert.equal(f.gate, GATES.asked);
    assert.equal(f.passes, false); // one labelled app cannot clear the gate: the interval is too wide
    assert.equal(r.findings['backend.mock_data_as_database|asked'].precision, 0.5);
    assert.equal(r.flips.labelled, 2); assert.equal(r.flips.falseFlips, 1); assert.equal(r.flips.passes, false);
    const miss = analyze({ bundles, prompts, labels: { e: { missed: true } } }).unflaggedMiss.asked;
    assert.equal(miss.missed, 1);
});

test('bundles without a prompt are counted, not scored; oversized apps are counted as skipped', () => {
    const r = analyze({ bundles: { x: { 'index.html': 'x' }, big: { 'index.html': 'y'.repeat(300_000) } }, prompts: [{ id: 'big', prompt: 'todo' }] });
    assert.equal(r.noPrompt, 1); assert.equal(r.skippedTooLarge, 1);
});

test('readers: bundle directories, <id>.html files, JSON, JSONL and text prompt files; the CLI runs end to end and writes only ids to --out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'honesty-'));
    try {
        fs.mkdirSync(path.join(dir, 'bundles', 'a', 'js'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'bundles', 'a', 'index.html'), APPS.fake_login.files['index.html']);
        fs.writeFileSync(path.join(dir, 'bundles', 'a', 'js', 'app.js'), 'var x = 1;');
        fs.writeFileSync(path.join(dir, 'bundles', 'a', 'logo.png'), 'not text');
        fs.writeFileSync(path.join(dir, 'bundles', 'b.html'), APPS.todo_local.files['index.html']);
        const b = readBundles(path.join(dir, 'bundles'));
        assert.deepEqual(Object.keys(b).sort(), ['a', 'b']);
        assert.deepEqual(Object.keys(b.a).sort(), ['index.html', 'js/app.js']);
        fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify([{ id: 'a', initial_prompt: 'login app' }, { id: 'b', prompt: 'todo' }, { id: 'c', prompt: '  ' }]));
        fs.writeFileSync(path.join(dir, 'p.jsonl'), '{"id":"a","prompt":"login app"}\n{"id":"b","prompt":"todo"}\n');
        fs.writeFileSync(path.join(dir, 'p.txt'), 'login app\n\ntodo\n');
        assert.equal(readPrompts(path.join(dir, 'p.json')).length, 2);
        assert.equal(readPrompts(path.join(dir, 'p.jsonl')).length, 2);
        assert.deepEqual(readPrompts(path.join(dir, 'p.txt')).map((p) => p.prompt), ['login app', 'todo']);
        const out = execFileSync('node', [SCRIPT, '--bundles', path.join(dir, 'bundles'), '--prompts', path.join(dir, 'p.json'), '--out', path.join(dir, 'out')], { encoding: 'utf8' });
        assert.match(out, /bundles 2/);
        assert.match(out, /backend\.fake_login \| asked/);
        const files = fs.readdirSync(path.join(dir, 'out'));
        assert.ok(files.includes('flips.txt') && files.some((f) => f.startsWith('sample_backend.fake_login')));
        for (const f of files.filter((n) => n.endsWith('.json'))) assert.ok(!/Sign in|password/i.test(fs.readFileSync(path.join(dir, 'out', f), 'utf8')), 'no app content in the samples');
        const json = JSON.parse(execFileSync('node', [SCRIPT, '--bundles', path.join(dir, 'bundles'), '--prompts', path.join(dir, 'p.json'), '--json'], { encoding: 'utf8' }));
        assert.equal(json.bundles, 2);
        assert.throws(() => execFileSync('node', [SCRIPT], { stdio: 'pipe' }));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
