import test from 'node:test';
import assert from 'node:assert/strict';
import { runPrepareImport, _running } from '../../lib/importRunner.js';
import { readZip } from '../../lib/zipKit.js';

const PAGE = '<!doctype html><html><head><meta name="viewport" content="x"><title>T</title></head><body><h1>Hi</h1></body></html>';
const SPIN = new URL('../helpers/spinWorker.mjs', import.meta.url);

test('a normal import runs in a thread and returns the cleaned bundle', async () => {
    const r = await runPrepareImport({ html: PAGE });
    assert.equal(r.ok, true); assert.equal(r.title, 'T'); assert.ok(Buffer.isBuffer(r.bundle));
    assert.deepEqual(readZip(r.bundle).files.map((f) => f.path), ['index.html']);
    assert.equal(_running(), 0);
});

test('a refusal comes back unchanged', async () => {
    const r = await runPrepareImport({ html: 'hi' });
    assert.deepEqual([r.ok, r.code, r.status], [false, 'no_index_html', 422]);
});

test('a check that never finishes is stopped at the time limit and the next one still works', async () => {
    const t = Date.now();
    const r = await runPrepareImport({ html: PAGE }, { timeoutMs: 300, workerFile: SPIN });
    assert.deepEqual([r.ok, r.code, r.status], [false, 'too_slow', 422]);
    assert.ok(Date.now() - t < 2000);
    assert.equal(_running(), 0);
    assert.equal((await runPrepareImport({ html: PAGE })).ok, true);
});

test('at most maxConcurrent checks run at once; the rest are told to come back', async () => {
    const slow = [1, 2].map(() => runPrepareImport({ html: PAGE }, { timeoutMs: 400, workerFile: SPIN, maxConcurrent: 2 }));
    const third = await runPrepareImport({ html: PAGE }, { maxConcurrent: 2 });
    assert.deepEqual([third.ok, third.code, third.status], [false, 'busy', 503]);
    await Promise.all(slow);
    assert.equal(_running(), 0);
});

test('a hostile 1 MB page finishes inside the limit (and does not hold the main thread)', async () => {
    const page = `<html><body>${'token'.repeat(200_000)}`.slice(0, 1024 * 1024 - 1);
    let ticks = 0; const iv = setInterval(() => { ticks += 1; }, 10);
    const t = Date.now();
    const r = await runPrepareImport({ html: page });
    clearInterval(iv);
    assert.ok(r.ok === true || r.code, JSON.stringify(r).slice(0, 100));
    assert.ok(Date.now() - t < 3000);
    assert.ok(ticks >= 1 || Date.now() - t < 50, 'the main thread kept running');
});
