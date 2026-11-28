import '../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { reserveGeneration } = await import('../../services/fairUse.js');

// A tiny stateful stand-in for the subscription_usage table (the real client is never contacted).
function fakeClient({ failInsert = false, failCount = false, tick = async () => {} } = {}) {
    const rows = []; let n = 0;
    return {
        rows,
        from(table) {
            assert.equal(table, 'subscription_usage');
            return {
                insert(row) {
                    return { select: () => ({ single: async () => {
                        await tick();
                        if (failInsert) return { data: null, error: { code: 'XX000' } };
                        const r = { id: ++n, ...row }; rows.push(r); return { data: { id: r.id }, error: null };
                    } }) };
                },
                select(_cols, opts) {
                    assert.equal(opts?.head, true);
                    const f = [];
                    const b = { eq(c, v) { f.push([c, v]); return b; }, gte(c, v) { f.push([c, v, 'gte']); return b; },
                        then(res, rej) { return (async () => { await tick(); if (failCount) return { count: null, error: { code: 'XX000' } };
                            return { count: rows.filter((r) => f.every(([c, v, op]) => (op === 'gte' ? r[c] >= v : r[c] === v))).length, error: null }; })().then(res, rej); } };
                    return b;
                },
                delete() { return { eq: async (_c, id) => { const i = rows.findIndex((r) => r.id === id); if (i >= 0) rows.splice(i, 1); return { error: null }; } }; },
            };
        },
    };
}
const env = (limit) => { process.env.VIBEBUILD_FAIR_USE_DAILY_GENERATIONS = String(limit); };

test('sequential: exactly the limit is allowed, the next is refused and leaves no row behind', async () => {
    env(3); const client = fakeClient();
    const out = [];
    for (let i = 0; i < 5; i++) out.push(await reserveGeneration('u1', { client }));
    assert.deepEqual(out.map((o) => o.allowed), [true, true, true, false, false]);
    assert.equal(client.rows.length, 3);
    assert.equal(out[3].fairUse, true); assert.equal(out[3].scope, 'daily_generations'); assert.equal(out[3].remaining, 0);
});

test('concurrent: parallel requests can never exceed the limit (a tie may refuse all, never admit extra)', async () => {
    for (const limit of [1, 3, 10]) {
        env(limit);
        const client = fakeClient({ tick: () => new Promise((r) => setImmediate(r)) });
        const out = await Promise.all(Array.from({ length: 40 }, () => reserveGeneration('u1', { client })));
        const allowed = out.filter((o) => o.allowed).length;
        assert.ok(allowed <= limit, `limit ${limit}: ${allowed} allowed`);
        assert.equal(client.rows.length, allowed, 'rows left equal admitted requests');
    }
});

test('a parallel burst below the limit is fully admitted', async () => {
    env(30); const client = fakeClient({ tick: () => new Promise((r) => setImmediate(r)) });
    const out = await Promise.all(Array.from({ length: 5 }, () => reserveGeneration('u1', { client })));
    assert.equal(out.filter((o) => o.allowed).length, 5);
});

test('release() takes the reservation back (the build never started)', async () => {
    env(1); const client = fakeClient();
    const a = await reserveGeneration('u1', { client });
    assert.equal((await reserveGeneration('u1', { client })).allowed, false);
    await a.release();
    assert.equal((await reserveGeneration('u1', { client })).allowed, true);
});

test('people are counted separately; the demo user and a missing id write nothing', async () => {
    env(1); const client = fakeClient();
    assert.equal((await reserveGeneration('u1', { client })).allowed, true);
    assert.equal((await reserveGeneration('u2', { client })).allowed, true);
    assert.equal((await reserveGeneration('demo-user', { client })).allowed, true);
    assert.equal((await reserveGeneration(undefined, { client })).allowed, true);
    assert.equal(client.rows.length, 2);
});

test('a database failure allows the build and says so (the global budget is the backstop)', async () => {
    env(1);
    const a = await reserveGeneration('u1', { client: fakeClient({ failInsert: true }) });
    assert.equal(a.allowed, true); assert.equal(a.degraded, true);
    const b = await reserveGeneration('u1', { client: fakeClient({ failCount: true }) });
    assert.equal(b.allowed, true); assert.equal(b.degraded, true);
});

test('counts only today (UTC): yesterday\'s rows do not count', async () => {
    env(1); const client = fakeClient();
    client.rows.push({ id: 99, user_id: 'u1', action_type: 'generation', created_at: '2026-11-27T23:59:59.000Z' });
    assert.equal((await reserveGeneration('u1', { client, now: new Date('2026-11-28T00:00:01Z') })).allowed, true);
});
