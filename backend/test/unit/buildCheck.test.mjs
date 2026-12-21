import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBuildCheck, storeBuildCheck } from '../../lib/buildCheck.js';

const now = () => new Date('2026-12-18T01:00:00Z');

test('normalizeBuildCheck keeps only the fixed shape', () => {
    assert.deepEqual(normalizeBuildCheck({ browser: 'passed', unresolved: 0 }, { now }), { browser: 'passed', unresolved: 0, at: '2026-12-18T01:00:00.000Z' });
    assert.deepEqual(normalizeBuildCheck({ browser: 'unavailable', reason: 'no_browser', extra: 'x', unresolved: 0 }, { now }), { browser: 'unavailable', reason: 'no_browser', unresolved: 0, at: '2026-12-18T01:00:00.000Z' });
    assert.deepEqual(normalizeBuildCheck({ browser: 'failed', reason: '<script>', unresolved: 1e6 }, { now }), { browser: 'failed', unresolved: 99, at: '2026-12-18T01:00:00.000Z' });
    assert.equal(normalizeBuildCheck({ browser: 'failed', unresolved: -3 }, { now }).unresolved, 0);
    assert.equal(normalizeBuildCheck({ browser: 'failed', unresolved: '2' }, { now }).unresolved, 0);
});

test('normalizeBuildCheck: nothing usable gives null (an older worker sends nothing)', () => {
    for (const raw of [undefined, null, 'passed', [], {}, { browser: 'ok' }, { browser: 1 }]) assert.equal(normalizeBuildCheck(raw), null);
});

const fakeDb = (result) => {
    const calls = [];
    return { calls, from: (table) => ({ update: (payload) => ({ eq: async (col, val) => { calls.push({ table, payload, col, val }); if (result instanceof Error) throw result; return result; } }) }) };
};
const quiet = async (fn) => { const w = console.warn, l = console.log; console.warn = console.log = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; } };

test('storeBuildCheck writes build_check on the project row', async () => {
    const db = fakeDb({ error: null });
    assert.equal(await quiet(() => storeBuildCheck(db, 'p1', { browser: 'passed', unresolved: 0 })), true);
    assert.equal(db.calls.length, 1);
    assert.equal(db.calls[0].table, 'projects');
    assert.equal(db.calls[0].col, 'id'); assert.equal(db.calls[0].val, 'p1');
    assert.equal(db.calls[0].payload.build_check.browser, 'passed');
});

test('storeBuildCheck: no check, a missing column, or a thrown error never fails and writes nothing bad', async () => {
    const none = fakeDb({ error: null });
    assert.equal(await storeBuildCheck(none, 'p1', undefined), false);
    assert.equal(none.calls.length, 0);
    assert.equal(await quiet(() => storeBuildCheck(fakeDb({ error: { code: '42703' } }), 'p1', { browser: 'passed' })), false);
    assert.equal(await quiet(() => storeBuildCheck(fakeDb(new Error('net')), 'p1', { browser: 'passed' })), false);
});

test('picture-only reports use the same opt-in and retain no free text', async () => {
    const db = fakeDb({ error: null });
    const env = { BUILD_REPORT_ENABLED: 'true' };
    assert.equal(await storeBuildCheck(db, 'p', { picture: 'image_unreadable' }, { env: {} }), false);
    assert.equal(await storeBuildCheck(db, 'p', { picture: 'other' }, { env }), false);
    assert.equal(await storeBuildCheck(db, 'p', { picture: 'image_unreadable' }, { env }), true);
    assert.equal(db.calls[0].payload.build_check.picture, 'image_unreadable');
});
