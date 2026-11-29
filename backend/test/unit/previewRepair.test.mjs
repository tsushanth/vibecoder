import './../helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewRepair } from '../../lib/previewRepair.js';
import { workerFailure, recordPreviewFailure, markProjectFailed, _deps } from '../../lib/buildFailure.js';
import { cleanProps, PROP_KEYS } from '../../lib/appEvents.js';
import { createBuildEvents } from '../../lib/buildEvents.js';
import { makeBuilder } from '../helpers/supabaseStub.mjs';

const NOW = Date.parse('2026-11-28T12:00:00Z');
const ID = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;

function db({ rows = [], deployments = new Set(), updates = [], fail = {} } = {}) {
    return { from: (t) => makeBuilder(t, (q) => {
        if (t === 'projects' && q.op === 'select') return { data: rows, error: fail.select || null };
        if (t === 'deployments') { const id = q.filters.find((f) => f[0] === 'eq' && f[1] === 'project_id')?.[2]; return { data: deployments.has(id) ? [{ id: 'd' }] : [], error: null }; }
        if (t === 'projects' && q.op === 'update') {
            const id = q.filters.find((f) => f[0] === 'eq')?.[2];
            if (q.payload?.error_reason === 'PREVIEW_RETRY_STARTED') return { data: [{ id }], error: null }; // the claim before a deploy: always won here (the race is tested against the stateful table below)
            updates.push({ id, ...q.payload }); return { data: null, error: fail.update || null };
        }
        return { data: null, error: null };
    }) };
}

test('workerFailure keeps only two fixed lowercase words', () => {
    assert.deepEqual(workerFailure({ stage: 'generate', code: 'check_failed' }), { stage: 'generate', code: 'check_failed' });
    for (const bad of [null, 'x', [], {}, { stage: 'generate' }, { stage: 'Gen', code: 'x' }, { stage: 'generate', code: 'make me a shop for jane@x.io' }, { stage: 'a'.repeat(30), code: 'x' }, { stage: 5, code: 'x' }]) assert.equal(workerFailure(bad), null, JSON.stringify(bad));
});

test('a worker failure with stage and code is stored as those two words, never the free text', async () => {
    _deps.report = () => {}; _deps.onFailed = null;
    const ops = [];
    const d = { from: (t) => makeBuilder(t, (q) => { ops.push(q.payload); return { data: null, error: null }; }) };
    await markProjectFailed(d, 'p1', 'WORKER_ERROR', { phase: 'build_complete', message: 'No app files were created for "a private idea"', ...workerFailure({ stage: 'generate', code: 'check_failed' }) });
    assert.deepEqual(ops, [{ status: 'failed' }, { error_reason: 'WORKER_ERROR: generate/check_failed' }]);
});

test('recordPreviewFailure stores PREVIEW_DEPLOY plus a short code, and maps anything else to unknown', async () => {
    const ops = [];
    const d = { from: (t) => makeBuilder(t, (q) => { ops.push(q.payload); return { data: null, error: null }; }) };
    await recordPreviewFailure(d, 'p1', 503);
    await recordPreviewFailure(d, 'p1', 'TimeoutError');
    await recordPreviewFailure(d, 'p1', 'bad text with a@b.co and spaces beyond forty characters long ok');
    await recordPreviewFailure(d, 'p1', undefined);
    assert.deepEqual(ops.map((o) => o.error_reason), ['PREVIEW_DEPLOY: 503', 'PREVIEW_DEPLOY: TimeoutError', 'PREVIEW_DEPLOY: unknown', 'PREVIEW_DEPLOY: unknown']);
});

test('preview repair: deploys a recent ready app that has no address, sets preview_url and registers it', async () => {
    const updates = []; const deployed = []; const registered = [];
    const r = createPreviewRepair({ supabase: db({ rows: [{ id: ID(1), bundle: 'B64' }], updates }), now: () => NOW, log: () => {},
        deploy: async (a) => { deployed.push(a); return { ok: true, status: 200 }; }, register: async (s, src) => { registered.push([s, src.projectId]); } });
    assert.deepEqual(await r.sweep(), { tried: 1, repaired: 1, failed: 0 });
    assert.deepEqual(deployed, [{ subdomain: 'prev-11111111', bundle: 'B64' }]);
    assert.deepEqual(updates, [{ id: ID(1), preview_url: 'https://prev-11111111.vibebuild.cc', error_reason: null }]);
    assert.deepEqual(registered, [['prev-11111111', ID(1)]]);
});

test('preview repair: a failed deploy is recorded once (error_reason) so it is not retried; a published-before project is left alone; at most `batch` per sweep', async () => {
    const updates = [];
    const rows = [1, 2, 3, 4, 5].map((n) => ({ id: ID(n), bundle: 'B' }));
    const r = createPreviewRepair({ supabase: db({ rows, deployments: new Set([ID(1)]), updates }), now: () => NOW, log: () => {}, batch: 2,
        deploy: async () => ({ ok: false, status: 502 }) });
    assert.deepEqual(await r.sweep(), { tried: 2, repaired: 0, failed: 2 });
    assert.deepEqual(updates.map((u) => u.error_reason), ['PREVIEW_RETRY_FAILED: 502', 'PREVIEW_RETRY_FAILED: 502']);
    assert.deepEqual(updates.map((u) => u.id), [ID(2), ID(3)]);
});

test('preview repair never throws: a failing query, a throwing deploy and a second sweep while one runs', async () => {
    const q1 = createPreviewRepair({ supabase: db({ fail: { select: { code: '42703' } } }), now: () => NOW, log: () => {}, deploy: async () => ({ ok: true }) });
    assert.deepEqual(await q1.sweep(), { tried: 0, repaired: 0, failed: 0 }); // a missing error_reason column: do nothing
    const updates = [];
    const q2 = createPreviewRepair({ supabase: db({ rows: [{ id: ID(1), bundle: 'B' }], updates }), now: () => NOW, log: () => {}, deploy: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } });
    assert.deepEqual(await q2.sweep(), { tried: 1, repaired: 0, failed: 1 });
    assert.equal(updates[0].error_reason, 'PREVIEW_RETRY_FAILED: TimeoutError');
    let release; const gate = new Promise((res) => { release = res; });
    const q3 = createPreviewRepair({ supabase: db({ rows: [{ id: ID(1), bundle: 'B' }] }), now: () => NOW, log: () => {}, deploy: async () => { await gate; return { ok: true }; } });
    const first = q3.sweep();
    assert.deepEqual(await q3.sweep(), { tried: 0, repaired: 0, failed: 0 });
    release(); await first;
});

test('build events carry backend_mode and smoke as allow-listed codes only', async () => {
    assert.ok(PROP_KEYS.includes('backend_mode') && PROP_KEYS.includes('smoke') && PROP_KEYS.includes('fail_stage') && PROP_KEYS.includes('fail_code'));
    assert.deepEqual(cleanProps({ backend_mode: 'device_only', smoke: 'warn', fail_stage: 'generate', fail_code: 'check_failed' }), { backend_mode: 'device_only', smoke: 'warn', fail_stage: 'generate', fail_code: 'check_failed' });
    assert.deepEqual(cleanProps({ backend_mode: 'my private prompt', smoke: 'fine', fail_stage: 'Make Me A Shop', fail_code: 'a@b.co' }), {});
    const emitted = [];
    const ev = createBuildEvents({ emit: (name, o) => emitted.push([name, o.props]), now: () => 1 });
    await ev.buildReady('p1', { userId: 'u1', extra: { backend_mode: 'platform', smoke: 'ok' } });
    assert.equal(emitted[0][0], 'build_ready');
    assert.equal(emitted[0][1].backend_mode, 'platform');
    assert.equal(emitted[0][1].smoke, 'ok');
});

// ---- the sweep against a table that really applies its filters (review of #171, finding 4)
// The stub above returns whatever rows it is given, so it could not show that the query selects the right ones. This one keeps rows,
// applies eq / is / or / like / gte / lte / order / limit the way PostgREST does, and applies updates, so state carries across sweeps.
function table(rows) {
    const clause = (row, c) => { const [col, op, ...v] = c.split('.'); const val = v.join('.'); return op === 'is' && val === 'null' ? row[col] == null : op === 'like' ? typeof row[col] === 'string' && row[col].startsWith(val.replace(/\*$/, '')) : false; };
    const sup = { from: (t) => makeBuilder(t, (q) => {
        if (t === 'deployments') return { data: [], error: null };
        let out = rows.slice(); let limit = Infinity; let order = null;
        for (const [f, a, b] of q.filters) {
            if (f === 'eq') out = out.filter((r) => r[a] === b);
            else if (f === 'is') out = out.filter((r) => (r[a] ?? null) === b);
            else if (f === 'gte') out = out.filter((r) => r[a] >= b);
            else if (f === 'lte') out = out.filter((r) => r[a] <= b);
            else if (f === 'or') out = out.filter((r) => a.split(',').some((c) => clause(r, c)));
            else if (f === 'order') order = [a, b?.ascending !== false];
            else if (f === 'limit') limit = a;
        }
        if (q.op === 'update') { out.forEach((r) => Object.assign(r, q.payload)); return { data: out.map((r) => ({ id: r.id })), error: null }; } // one synchronous step: rows are matched and changed together, as a single UPDATE is
        if (order) out.sort((x, y) => (x[order[0]] < y[order[0]] ? -1 : 1) * (order[1] ? 1 : -1));
        return { data: out.slice(0, limit).map((r) => ({ id: r.id, bundle: r.bundle })), error: null };
    }) };
    return sup;
}
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const row = (n, o = {}) => ({ id: ID(n), bundle: 'B', status: 'ready', preview_url: null, published_url: null, error_reason: null, created_at: ago(60), updated_at: ago(10), ...o });

test('preview repair selects BOTH rows that never got a preview: no reason yet, and the request\'s own PREVIEW_DEPLOY failure; and nothing else', async () => {
    const rows = [
        row(1), row(2, { error_reason: 'PREVIEW_DEPLOY: 502' }), row(3, { error_reason: 'PREVIEW_RETRY_FAILED: 502' }), row(4, { error_reason: 'WORKER_ERROR: generate/check_failed' }),
        row(5, { status: 'building' }), row(6, { preview_url: 'https://x' }), row(7, { published_url: 'https://y' }), row(8, { updated_at: ago(400) }),
    ];
    const deployed = [];
    const r = createPreviewRepair({ supabase: table(rows), now: () => NOW, log: () => {}, deploy: async (a) => { deployed.push(a.subdomain); return { ok: true }; } });
    assert.deepEqual(await r.sweep(), { tried: 2, repaired: 2, failed: 0 });
    assert.deepEqual(deployed.sort(), ['prev-11111111', 'prev-22222222']);
    assert.equal(rows[0].preview_url, 'https://prev-11111111.vibebuild.cc'); assert.equal(rows[1].preview_url, 'https://prev-22222222.vibebuild.cc');
    assert.deepEqual(await r.sweep(), { tried: 0, repaired: 0, failed: 0 }, 'repaired rows leave the set');
});

test('preview repair: a failed retry is marked so the sweep tries a project once, and the batch of 3 per sweep holds with both row kinds', async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => row(n, n % 2 ? {} : { error_reason: 'PREVIEW_DEPLOY: 503' }));
    let calls = 0;
    const r = createPreviewRepair({ supabase: table(rows), now: () => NOW, log: () => {}, deploy: async () => { calls += 1; return { ok: false, status: 502 }; } });
    assert.deepEqual(await r.sweep(), { tried: 3, repaired: 0, failed: 3 });
    assert.equal(rows.filter((x) => /^PREVIEW_RETRY_FAILED: 502$/.test(x.error_reason)).length, 3);
    assert.deepEqual(await r.sweep(), { tried: 2, repaired: 0, failed: 2 }); // the other two; the three already retried are not tried again
    assert.deepEqual(await r.sweep(), { tried: 0, repaired: 0, failed: 0 });
    assert.equal(calls, 5);
});

test('preview repair ages a project from when it became ready, not from when it was created', async () => {
    const rows = [row(1, { created_at: ago(120), updated_at: ago(1) }), row(2, { created_at: ago(5), updated_at: ago(5) })]; // a slow build that just finished vs a quick one
    const r = createPreviewRepair({ supabase: table(rows), now: () => NOW, log: () => {}, deploy: async () => ({ ok: true }) });
    assert.deepEqual(await r.sweep(), { tried: 1, repaired: 1, failed: 0 });
    assert.equal(rows[0].preview_url, null, 'ready one minute ago: the request\'s own deploy may still be running');
    assert.ok(rows[1].preview_url);
    const later = createPreviewRepair({ supabase: table(rows), now: () => NOW + 3 * 60_000, log: () => {}, deploy: async () => ({ ok: true }) });
    assert.deepEqual(await later.sweep(), { tried: 1, repaired: 1, failed: 0 });
});

// ---- several API machines at once, and the stale reason (recheck of #171, S4)
test('two instances sweeping the same rows at the same time deploy each row once', async () => {
    const rows = [1, 2, 3].map((n) => row(n, n === 2 ? { error_reason: 'PREVIEW_DEPLOY: 503' } : {}));
    const sup = table(rows); const deployed = [];
    let release; const gate = new Promise((res) => { release = res; });
    const mk = () => createPreviewRepair({ supabase: sup, now: () => NOW, log: () => {}, deploy: async (a) => { deployed.push(a.subdomain); await gate; return { ok: true }; } });
    const a = mk(); const b = mk();
    const pa = a.sweep(); const pb = b.sweep();
    await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); release();
    const [ra, rb] = await Promise.all([pa, pb]);
    assert.equal(ra.tried + rb.tried, 3, JSON.stringify([ra, rb]));
    assert.equal(deployed.length, 3); assert.equal(new Set(deployed).size, 3, 'no row deployed twice');
});

test('a successful retry clears the stale PREVIEW_DEPLOY reason; a failed one leaves PREVIEW_RETRY_FAILED; a claimed row is never taken again', async () => {
    const rows = [row(1, { error_reason: 'PREVIEW_DEPLOY: 502' }), row(2, { error_reason: 'PREVIEW_DEPLOY: 502' })];
    const r = createPreviewRepair({ supabase: table(rows), now: () => NOW, log: () => {}, deploy: async (a) => (a.subdomain === 'prev-11111111' ? { ok: true } : { ok: false, status: 504 }) });
    assert.deepEqual(await r.sweep(), { tried: 2, repaired: 1, failed: 1 });
    assert.equal(rows[0].error_reason, null); assert.ok(rows[0].preview_url);
    assert.equal(rows[1].error_reason, 'PREVIEW_RETRY_FAILED: 504');
    const stuck = [row(3, { error_reason: 'PREVIEW_RETRY_STARTED' })]; // another machine died mid-attempt
    assert.deepEqual(await createPreviewRepair({ supabase: table(stuck), now: () => NOW, log: () => {}, deploy: async () => ({ ok: true }) }).sweep(), { tried: 0, repaired: 0, failed: 0 });
});
