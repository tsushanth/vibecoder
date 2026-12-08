import test from 'node:test';
import assert from 'node:assert/strict';
import { createSuggestionPrefs } from '../../lib/suggestionPrefs.js';
import { makeBuilder } from '../helpers/supabaseStub.mjs';

function client(handler) { return { from: (t) => makeBuilder(t, handler) }; }
const eq = (q, col) => q.filters.find((f) => f[0] === 'eq' && f[1] === col)?.[2];
const MISSING = { code: '42703', message: 'column users.suggestion_notifications_enabled does not exist' };

test('allowed: on by default (no row, null, true), off when the account or the project says false', async () => {
    let u = null; let p = null;
    const prefs = createSuggestionPrefs({ client: client((q) => (q.table === 'users' ? { data: u, error: null } : { data: p, error: null })), ttlMs: 0 });
    assert.equal(await prefs.allowed('a', 'p1'), true);
    u = {}; p = { creator_id: 'a' }; assert.equal(await prefs.allowed('a', 'p1'), true, 'a null column reads as on');
    u = { suggestion_notifications_enabled: true }; p = { creator_id: 'a', suggestions_enabled: true }; assert.equal(await prefs.allowed('a', 'p1'), true);
    u = { suggestion_notifications_enabled: false }; assert.equal(await prefs.allowed('a', 'p1'), false);
    u = { suggestion_notifications_enabled: true }; p = { creator_id: 'a', suggestions_enabled: false }; assert.equal(await prefs.allowed('a', 'p1'), false);
    assert.equal(await prefs.allowed('a', undefined), true, 'a new build has no project row yet: only the account counts');
    p = { creator_id: 'someone-else', suggestions_enabled: false }; assert.equal(await prefs.allowed('a', 'p1'), true, 'a project row that is not theirs is ignored');
});

test('allowed never throws and never blocks: a missing column, a database error or a thrown error all read as on', async () => {
    for (const make of [() => ({ data: null, error: MISSING }), () => ({ data: null, error: { code: '57P01' } }), () => { throw new Error('boom'); }]) {
        const prefs = createSuggestionPrefs({ client: client(make), ttlMs: 0 });
        assert.equal(await prefs.allowed('a', 'p1'), true);
    }
    assert.equal(await createSuggestionPrefs({ client: client(() => ({})), ttlMs: 0 }).allowed(undefined, 'p'), true);
});

test('answers are cached briefly and a write forgets them', async () => {
    let t = 1000; let reads = 0; let flag = true;
    const prefs = createSuggestionPrefs({ now: () => t, ttlMs: 30_000, client: client((q) => { if (q.op === 'update') { flag = q.payload.suggestion_notifications_enabled; return { data: [{}], error: null }; } if (q.table === 'users') reads++; return { data: { suggestion_notifications_enabled: flag }, error: null }; }) });
    assert.equal(await prefs.allowed('a'), true); assert.equal(await prefs.allowed('a'), true); assert.equal(reads, 1);
    assert.equal(await prefs.setAccount('a', false), 'ok'); assert.equal(await prefs.allowed('a'), false);
    t += 31_000; assert.equal(reads, 2); await prefs.allowed('a'); assert.equal(reads, 3);
});

test('settings reads and writes report what happened', async () => {
    const prefs = createSuggestionPrefs({ client: client((q) => (q.op === 'update' ? { data: [], error: null } : { data: null, error: MISSING })), ttlMs: 0 });
    assert.deepEqual(await prefs.getAccount('a'), { enabled: true, available: false });
    assert.equal(await prefs.setAccount('a', false), 'no_account'); assert.equal(await prefs.setProject('a', 'p', false), 'not_found');
    const failing = createSuggestionPrefs({ client: client(() => ({ data: null, error: MISSING })), ttlMs: 0 });
    assert.equal(await failing.setAccount('a', false), 'unavailable'); assert.equal(await failing.setProject('a', 'p', false), 'unavailable');
    const broken = createSuggestionPrefs({ client: client(() => ({ data: null, error: { code: '57P01' } })), ttlMs: 0 });
    assert.equal(await broken.setAccount('a', false), 'error'); assert.equal((await broken.getAccount('a')).failed, true);
});
