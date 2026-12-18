import test from 'node:test';
import assert from 'node:assert/strict';
import { createChangeLog } from '../../lib/changeLog.js';

test('the last change of a project: running, then how it ended; a later one takes over; old ones are forgotten', () => {
    let t = 0; const log = createChangeLog({ now: () => t, ttlMs: 100, maxEntries: 2 });
    const first = log.started('p', ' make it green ');
    assert.deepEqual(log.read('p', 'make it green'), { state: 'running' });
    assert.deepEqual(log.read('p', 'make it red'), { state: 'unknown' });
    first.applied({ changed: 'Green.' });
    first.failed(); // the first word stands
    assert.deepEqual(log.read('p', 'make it green'), { state: 'applied', notes: { changed: 'Green.' } });
    const second = log.started('p', 'make it red');
    first.applied({ changed: 'late' });
    assert.deepEqual(log.read('p', 'make it red'), { state: 'running' });
    second.applied({ unchanged: true });
    assert.equal(log.read('p', 'make it red').state, 'unchanged');
    t = 100;
    assert.deepEqual(log.read('p', 'make it red'), { state: 'unknown' });
    log.started('a', 'x'); log.started('b', 'x'); log.started('c', 'x');
    assert.equal(log.size(), 2);
});
