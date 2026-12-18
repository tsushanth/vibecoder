// Real build stages for the progress screen (lib/buildStage.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStageTracker, postStage, progressUrlFor, stageStatus } from '../lib/buildStage.js';

test('progressUrlFor: the progress route next to build-complete, with or without a query', () => {
    assert.equal(progressUrlFor('https://api.example/api/projects/abc/build-complete'), 'https://api.example/api/projects/abc/progress');
    assert.equal(progressUrlFor('https://api.example/api/projects/abc/build-complete?push=question'), 'https://api.example/api/projects/abc/progress');
    assert.equal(progressUrlFor('https://api.example/hook'), null);
    assert.equal(progressUrlFor(undefined), null);
});

test('tracker: first model call generates, checks check, a model call after a check repairs; repeats are not reported', async () => {
    const seen = [];
    const t = createStageTracker((stage, seq) => seen.push([stage, seq]));
    const llm = { isOpen: () => false, calls: 0, async chat() { this.calls += 1; return { text: 'x' }; } };
    const chat = t.wrapLlm(llm);
    const check = t.wrapCheck(async (files) => ({ ok: files === 'good' }));
    t.generating();
    await chat.chat({});
    assert.equal((await check('bad')).ok, false);
    await chat.chat({});
    assert.equal((await check('good')).ok, true);
    assert.deepEqual(seen, [['generating', 1], ['checking', 2], ['repairing', 3], ['checking', 4]]);
    assert.equal(llm.calls, 2, 'the real chat ran, with its own this');
    assert.equal(chat.isOpen(), false, 'other methods pass through');
    assert.equal(t.stage, 'checking');
});

test('tracker: a failing reporter never breaks the build', async () => {
    const t = createStageTracker(() => { throw new Error('boom'); });
    const check = t.wrapCheck(async () => 'ran');
    assert.equal(await check(), 'ran');
});

test('stageStatus keeps the old fields for older clients', () => {
    assert.deepEqual(stageStatus('repairing'), { type: 'status', stage: 'repairing', phase: 'fix', message: 'Fixing problems the check found', progressPercent: 75, progressEndPct: 95 });
    assert.equal(stageStatus('polishing'), null);
    assert.equal(stageStatus('generating', { change: true }).message, 'Making your change');
    assert.equal(stageStatus('checking', { change: true }).message, 'Checking that your app works');
});

test('postStage: posts stage and seq with the worker secret; false on failure, never throws', async () => {
    let sent;
    const ok = await postStage({ url: 'https://a/p', secret: 's', stage: 'checking', seq: 2, fetchImpl: async (u, o) => { sent = { u, o }; return { ok: true }; } });
    assert.equal(ok, true);
    assert.equal(sent.u, 'https://a/p');
    assert.equal(sent.o.headers['x-worker-secret'], 's');
    assert.deepEqual(JSON.parse(sent.o.body), { stage: 'checking', seq: 2 });
    assert.equal(await postStage({ url: 'https://a/p', stage: 'checking', fetchImpl: async () => { throw new Error('down'); } }), false);
    assert.equal(await postStage({ url: 'https://a/p', stage: 'polishing', fetchImpl: async () => ({ ok: true }) }), false);
    assert.equal(await postStage({ url: null, stage: 'checking' }), false);
});
