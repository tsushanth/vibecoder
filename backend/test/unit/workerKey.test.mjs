import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isWorkerKey } from '../../lib/workerKey.js';

const current = 'current-key-0123456789';
const previous = 'previous-key-0123456789';

test('only the current key is accepted when no previous key is set', () => {
    assert.equal(isWorkerKey(current, current, undefined), true);
    assert.equal(isWorkerKey(previous, current, undefined), false);
    assert.equal(isWorkerKey(previous, current, ''), false);
});

test('during a changeover both keys are accepted and nothing else', () => {
    assert.equal(isWorkerKey(current, current, previous), true);
    assert.equal(isWorkerKey(previous, current, previous), true);
    assert.equal(isWorkerKey('some-other-key-0123456', current, previous), false);
});

test('missing, non-text and short values open nothing', () => {
    for (const sent of [undefined, null, '', 0, {}, [current]]) assert.equal(isWorkerKey(sent, current, previous), false);
    assert.equal(isWorkerKey(previous, undefined, previous), false);
    assert.equal(isWorkerKey(previous, '', previous), false);
    assert.equal(isWorkerKey('short', current, 'short'), false);
});

test('the previous key is read from the environment by default', () => {
    const before = process.env.WORKER_SECRET_PREVIOUS;
    try {
        process.env.WORKER_SECRET_PREVIOUS = previous;
        assert.equal(isWorkerKey(previous, current), true);
        delete process.env.WORKER_SECRET_PREVIOUS;
        assert.equal(isWorkerKey(previous, current), false);
    } finally {
        if (before === undefined) delete process.env.WORKER_SECRET_PREVIOUS;
        else process.env.WORKER_SECRET_PREVIOUS = before;
    }
});

test('the backend and worker copies are identical', () => {
    const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
    assert.equal(read('../../lib/workerKey.js'), read('../../../worker/lib/workerKey.js'));
});
