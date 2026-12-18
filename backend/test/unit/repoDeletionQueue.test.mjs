import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { enqueueRepoDeletions, retryRepoDeletions, backoffMs, QUEUE_TABLE } = await import('../../lib/repoDeletionQueue.js');

const P1 = '0123abcd-0123-4abc-8def-0123456789ab';
const P2 = '9999abcd-0123-4abc-8def-0123456789ab';
const P3 = '5555abcd-0123-4abc-8def-0123456789ab';
const T0 = Date.parse('2026-12-18T00:00:00Z');
const H = 60 * 60 * 1000;
const quiet = () => {};

// Minimal chainable stand-in for the supabase-js calls the queue makes.
function fakeDb({ queue = [], projects = [], fail = {} } = {}) {
    const db = { queue: new Map(queue.map((r) => [r.repo_name, { attempts: 0, ...r }])), projects, upserts: [] };
    db.from = (table) => {
        const f = []; let op = 'select'; let payload; let lim = Infinity;
        const q = {
            select() { return q; }, order() { return q; },
            lte(c, v) { f.push((r) => r[c] <= v); return q; },
            in(c, v) { f.push((r) => v.includes(r[c])); return q; },
            eq(c, v) { f.push((r) => r[c] === v); return q; },
            limit(n) { lim = n; return q; },
            upsert(rows) { op = 'upsert'; payload = rows; return q; },
            update(p) { op = 'update'; payload = p; return q; },
            delete() { op = 'delete'; return q; },
            then(res, rej) {
                try {
                    if (fail[`${table}.${op}`]) return Promise.resolve({ data: null, error: { code: 'XX' } }).then(res, rej);
                    if (table === QUEUE_TABLE) {
                        if (op === 'upsert') { db.upserts.push(payload); for (const r of payload) if (!db.queue.has(r.repo_name)) db.queue.set(r.repo_name, { attempts: 0, ...r }); return Promise.resolve({ error: null }).then(res, rej); }
                        const rows = [...db.queue.values()].filter((r) => f.every((fn) => fn(r)));
                        if (op === 'delete') for (const r of rows) db.queue.delete(r.repo_name);
                        if (op === 'update') for (const r of rows) Object.assign(r, payload);
                        return Promise.resolve({ data: rows.slice(0, lim), error: null }).then(res, rej);
                    }
                    if (table === 'projects') return Promise.resolve({ data: db.projects.filter((r) => f.every((fn) => fn(r))), error: null }).then(res, rej);
                    return Promise.resolve({ data: [], error: null }).then(res, rej);
                } catch (e) { return Promise.reject(e).then(res, rej); }
            },
        };
        return q;
    };
    return db;
}
const due = (id, extra = {}) => ({ repo_name: `app-${id}`, project_id: id, queued_at: new Date(T0 - H).toISOString(), next_attempt_at: new Date(T0 - 1000).toISOString(), ...extra });
const okDelete = (calls) => async (names) => { calls.push(...names); return { total: names.length, failed: 0 }; };
const badDelete = (calls) => async (names) => { calls.push(...names); return { total: names.length, failed: names.length }; };

test('enqueue: app-<id> per project uuid, junk ids skipped, duplicates collapsed', async () => {
    const db = fakeDb();
    assert.equal(await enqueueRepoDeletions(db, [P1, P1, 'nope', null, P2], { now: () => T0 }), 2);
    assert.deepEqual([...db.queue.keys()].sort(), [`app-${P1}`, `app-${P2}`].sort());
    assert.equal(db.queue.get(`app-${P1}`).project_id, P1);
    assert.equal(await enqueueRepoDeletions(db, [], {}), 0);
});

test('enqueue: a failed write resolves -1 and never throws', async () => {
    const db = fakeDb({ fail: { [`${QUEUE_TABLE}.upsert`]: true } });
    assert.equal(await enqueueRepoDeletions(db, [P1], { log: quiet }), -1);
    const throwing = { from: () => { throw new Error('boom'); } };
    assert.equal(await enqueueRepoDeletions(throwing, [P1], { log: quiet }), -1);
});

test('retry: a deleted project repo is deleted through the build server and leaves the queue', async () => {
    const db = fakeDb({ queue: [due(P1)] });
    const calls = [];
    const out = await retryRepoDeletions({ db, deleteRepos: okDelete(calls), now: () => T0, log: quiet });
    assert.deepEqual(out, { due: 1, deleted: 1, failed: 0, dropped: 0, skipped: 0 });
    assert.deepEqual(calls, [`app-${P1}`]);
    assert.equal(db.queue.size, 0);
});

test('retry: a failure stays queued with attempts+1 and a later next attempt', async () => {
    const db = fakeDb({ queue: [due(P1, { attempts: 2 })] });
    const out = await retryRepoDeletions({ db, deleteRepos: badDelete([]), now: () => T0, log: quiet });
    assert.equal(out.failed, 1);
    const row = db.queue.get(`app-${P1}`);
    assert.equal(row.attempts, 3);
    assert.equal(Date.parse(row.next_attempt_at), T0 + backoffMs(3));
});

test('retry: entries not yet due are not touched', async () => {
    const db = fakeDb({ queue: [due(P1, { next_attempt_at: new Date(T0 + H).toISOString() })] });
    const calls = [];
    assert.equal((await retryRepoDeletions({ db, deleteRepos: okDelete(calls), now: () => T0, log: quiet })).due, 0);
    assert.deepEqual(calls, []);
});

test('retry: a project that still exists keeps its repo; the entry is dropped only after a day', async () => {
    const db = fakeDb({ queue: [due(P1), due(P2, { queued_at: new Date(T0 - 25 * H).toISOString() })], projects: [{ id: P1, github_repo: `app-${P1}` }, { id: P2, github_repo: `app-${P2}` }] });
    const calls = [];
    const out = await retryRepoDeletions({ db, deleteRepos: okDelete(calls), now: () => T0, log: quiet });
    assert.deepEqual(calls, []);
    assert.equal(out.skipped, 1); assert.equal(out.dropped, 1);
    assert.ok(db.queue.has(`app-${P1}`)); assert.ok(!db.queue.has(`app-${P2}`));
});

test('retry: another project that records the repo name keeps it', async () => {
    const db = fakeDb({ queue: [due(P1)], projects: [{ id: P3, github_repo: `app-${P1}` }] });
    const calls = [];
    await retryRepoDeletions({ db, deleteRepos: okDelete(calls), now: () => T0, log: quiet });
    assert.deepEqual(calls, []);
});

test('retry: a failed projects read deletes nothing', async () => {
    const db = fakeDb({ queue: [due(P1)], fail: { 'projects.select': true } });
    const calls = [];
    assert.deepEqual(await retryRepoDeletions({ db, deleteRepos: okDelete(calls), now: () => T0, log: quiet }), { error: 'projects_read' });
    assert.deepEqual(calls, []);
    assert.ok(db.queue.has(`app-${P1}`));
});

test('retry: a failed queue read or a malformed entry deletes nothing', async () => {
    const calls = [];
    assert.deepEqual(await retryRepoDeletions({ db: fakeDb({ queue: [due(P1)], fail: { [`${QUEUE_TABLE}.select`]: true } }), deleteRepos: okDelete(calls), now: () => T0 }), { error: 'queue_read' });
    const db = fakeDb({ queue: [{ ...due(P1), repo_name: 'app-other-repo-name-x' }] });
    assert.equal((await retryRepoDeletions({ db, deleteRepos: okDelete(calls), now: () => T0, log: quiet })).due, 0);
    assert.deepEqual(calls, []);
});

test('retry: logs counts only, never names or ids', async () => {
    const l = [];
    await retryRepoDeletions({ db: fakeDb({ queue: [due(P1), due(P2)] }), deleteRepos: badDelete([]), now: () => T0, log: (m) => l.push(m) });
    assert.equal(l.length, 1);
    assert.ok(!l[0].includes(P1) && !l[0].includes('app-'), l[0]);
});

test('backoff: 15 min doubling, capped at a day', () => {
    assert.equal(backoffMs(1), 15 * 60 * 1000);
    assert.equal(backoffMs(2), 30 * 60 * 1000);
    assert.equal(backoffMs(50), 24 * H);
});
