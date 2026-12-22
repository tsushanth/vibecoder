import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBuilder } from '../helpers/supabaseStub.mjs';
import { topUpSuggestionPool, POOL_MIN, POOL_TARGET } from '../../lib/suggestionPool.js';
import { BUILT_IN_SUGGESTIONS } from '../../lib/builtInSuggestions.js';

// A tiny stateful project_suggestions table behind the chainable stub.
function fakeDb(rows, { fail = null } = {}) {
    const table = rows.map((r, i) => ({ id: `id-${i}`, used_at: null, ...r }));
    const filt = (q) => table.filter((r) => q.filters.every(([op, col, val]) => (op === 'eq' ? r[col] === val : op === 'in' ? val.includes(r[col]) : true)));
    const handler = (q) => {
        if (fail === q.op) return { data: null, error: { code: 'XX000' } };
        if (q.op === 'select') {
            const sel = q.filters.find((f) => f[0] === 'select');
            if (sel?.[2]?.head) return { data: null, count: filt(q).length, error: null };
            let out = filt(q);
            if (q.filters.some((f) => f[0] === 'order')) out = [...out].sort((a, b) => String(a.used_at ?? '').localeCompare(String(b.used_at ?? '')));
            const lim = q.filters.find((f) => f[0] === 'limit'); if (lim) out = out.slice(0, lim[1]);
            return { data: out.map((r) => ({ ...r })), error: null };
        }
        if (q.op === 'update') { for (const r of filt(q)) Object.assign(r, { ...q.payload, prev_used_at: r.used_at }); return { data: null, error: null }; }
        if (q.op === 'upsert') {
            for (const p of q.payload) if (!table.some((r) => r.prompt === p.prompt)) table.push({ id: `id-${table.length}`, used_at: null, ...p });
            return { data: null, error: null };
        }
        return { data: null, error: null };
    };
    return { table, db: { from: (t) => { assert.equal(t, 'project_suggestions'); return makeBuilder(t, handler); } } };
}
const active = (table) => table.filter((r) => r.status === 'active').length;

test('the production state (6 used rows, none active) is refilled: used rows come back, then built-ins fill to the target', async () => {
    const used = BUILT_IN_SUGGESTIONS.slice(0, 0).concat([1, 2, 3, 4, 5, 6].map((n) => ({ label: `Old ${n}`, prompt: `old prompt ${n}`, status: 'used', used_at: `2026-03-0${n}` })));
    const { table, db } = fakeDb(used);
    const r = await topUpSuggestionPool({ db, builtIns: BUILT_IN_SUGGESTIONS });
    assert.deepEqual(r, { active: POOL_TARGET, recycled: 6, added: POOL_TARGET - 6 });
    assert.equal(active(table), POOL_TARGET);
    assert.ok(table.filter((r) => r.source === 'built_in').every((r) => BUILT_IN_SUGGESTIONS.some((b) => b.prompt === r.prompt)));
    assert.equal(new Set(table.map((r) => r.prompt)).size, table.length, 'no duplicate prompts');
});

test('a healthy pool is left alone', async () => {
    const { table, db } = fakeDb(BUILT_IN_SUGGESTIONS.slice(0, POOL_MIN).map((s) => ({ ...s, status: 'active' })));
    const r = await topUpSuggestionPool({ db, builtIns: BUILT_IN_SUGGESTIONS });
    assert.deepEqual(r, { active: POOL_MIN, recycled: 0, added: 0 });
    assert.equal(table.length, POOL_MIN);
});

test('it keeps working as chips are used: after every built-in is in the table, used ones rotate back (least recently used first)', async () => {
    const rows = BUILT_IN_SUGGESTIONS.map((s, i) => ({ ...s, status: 'used', used_at: `2026-12-${String(10 + (i % 20)).padStart(2, '0')}` }));
    const { table, db } = fakeDb(rows);
    const r = await topUpSuggestionPool({ db, builtIns: BUILT_IN_SUGGESTIONS });
    assert.equal(r.recycled, POOL_TARGET); assert.equal(r.added, 0); assert.equal(active(table), POOL_TARGET);
    const newestBack = table.filter((x) => x.status === 'active').map((x) => x.prev_used_at ?? '').sort().pop();
    const oldestLeft = table.filter((x) => x.status === 'used').map((x) => x.used_at).sort()[0];
    assert.ok(!oldestLeft || newestBack === '' || newestBack <= oldestLeft, 'the least recently used come back first');
});

test('a database error is reported, never thrown, and stops the pass', async () => {
    const { db } = fakeDb([], { fail: 'upsert' });
    const r = await topUpSuggestionPool({ db, builtIns: BUILT_IN_SUGGESTIONS });
    assert.equal(r.error, 'insert');
    const broken = { from: () => { throw new Error('down'); } };
    assert.deepEqual(await topUpSuggestionPool({ db: broken, builtIns: BUILT_IN_SUGGESTIONS }), { error: 'unreachable' });
});
