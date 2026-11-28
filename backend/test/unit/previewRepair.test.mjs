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
        if (t === 'projects' && q.op === 'update') { updates.push({ id: q.filters.find((f) => f[0] === 'eq')?.[2], ...q.payload }); return { data: null, error: fail.update || null }; }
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
    assert.deepEqual(updates, [{ id: ID(1), preview_url: 'https://prev-11111111.vibebuild.cc' }]);
    assert.deepEqual(registered, [['prev-11111111', ID(1)]]);
});

test('preview repair: a failed deploy is recorded once (error_reason) so it is not retried; a published-before project is left alone; at most `batch` per sweep', async () => {
    const updates = [];
    const rows = [1, 2, 3, 4, 5].map((n) => ({ id: ID(n), bundle: 'B' }));
    const r = createPreviewRepair({ supabase: db({ rows, deployments: new Set([ID(1)]), updates }), now: () => NOW, log: () => {}, batch: 2,
        deploy: async () => ({ ok: false, status: 502 }) });
    assert.deepEqual(await r.sweep(), { tried: 2, repaired: 0, failed: 2 });
    assert.deepEqual(updates.map((u) => u.error_reason), ['PREVIEW_DEPLOY: 502', 'PREVIEW_DEPLOY: 502']);
    assert.deepEqual(updates.map((u) => u.id), [ID(2), ID(3)]);
});

test('preview repair never throws: a failing query, a throwing deploy and a second sweep while one runs', async () => {
    const q1 = createPreviewRepair({ supabase: db({ fail: { select: { code: '42703' } } }), now: () => NOW, log: () => {}, deploy: async () => ({ ok: true }) });
    assert.deepEqual(await q1.sweep(), { tried: 0, repaired: 0, failed: 0 }); // a missing error_reason column: do nothing
    const updates = [];
    const q2 = createPreviewRepair({ supabase: db({ rows: [{ id: ID(1), bundle: 'B' }], updates }), now: () => NOW, log: () => {}, deploy: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } });
    assert.deepEqual(await q2.sweep(), { tried: 1, repaired: 0, failed: 1 });
    assert.equal(updates[0].error_reason, 'PREVIEW_DEPLOY: TimeoutError');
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
