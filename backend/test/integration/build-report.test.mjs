import './../helpers/env.mjs';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// Real build progress, the stored build report and the reviewed plan, over HTTP. Every part is behind a flag that is OFF by default: with the flags
// off the new fields must be dropped on arrival and absent on the way out.
const PID = '11111111-2222-4333-8444-555555555555';
const USER = 'user-id-12345678';
const ops = [];
let row; let missingColumn = false; let readRow = null; let workerBodies = [];
stubSupabase(supabase, (q) => {
    ops.push({ table: q.table, op: q.op, payload: q.payload, select: q.filters.find((f) => f[0] === 'select')?.[1] });
    if (q.table === 'projects' && q.op === 'update' && q.payload && ('build_report' in q.payload) && missingColumn) return { data: null, error: { code: '42703', message: 'column "build_report" does not exist' } };
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: q.payload.id }, error: null };
    if (q.table === 'projects' && q.op === 'select' && q.single) {
        const sel = String(q.filters.find((f) => f[0] === 'select')?.[1] || '');
        if (/build_report/.test(sel)) return readRow ? { data: readRow, error: null } : { data: null, error: { code: '42703', message: 'no such column' } };
        return { data: row, error: null };
    }
    if (q.table === 'projects' && q.op === 'select') return { data: [], error: null, count: 0 };
    return { data: null, error: null };
});
const { default: projects, _internals: I } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch; let srv;
const FLAGS = ['REAL_PROGRESS_ENABLED', 'BUILD_REPORT_ENABLED', 'PLAN_USED_ENABLED'];
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.hostname === 'worker.test' && u.pathname === '/generate') { workerBodies.push(JSON.parse(o.body)); return Promise.resolve(new Response('{}', { status: 202 })); }
        return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', projects); srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { for (const f of FLAGS) delete process.env[f]; globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => {
    for (const f of FLAGS) delete process.env[f];
    ops.length = 0; missingColumn = false; readRow = null; workerBodies = []; I.buildProgress.clear();
    row = { id: PID, creator_id: USER, status: 'building', created_at: new Date(Date.now() - 60_000).toISOString(), updated_at: new Date(Date.now() - 60_000).toISOString(), title: 't', description: 'd', bundle: 'QUJD', is_public: false, initial_prompt: 'p' };
});
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
const call = (method, p, body, headers = {}) => quiet(() => realFetch(`${srv.base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }));
const W = { 'x-worker-secret': 'test-worker-secret' };
const postProgress = (body, headers = W) => call('POST', `/api/projects/${PID}/progress`, body, headers);
const poll = async () => (await call('GET', `/api/projects/${PID}/progress`)).json();
const complete = (body) => call('POST', `/api/projects/${PID}/build-complete`, { secret: 'test-worker-secret', userId: USER, ...body });
const reportUpdates = () => ops.filter((o) => o.table === 'projects' && o.op === 'update' && o.payload && 'build_report' in o.payload);
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 30)); };

const STAGE_EVENT = { phase: 'validate', message: 'Testing your app', detail: 'Testing your app', percent: 70, stage: 'checking' };

// ---------- progress: flag off is exactly the old behaviour
test('flag off: a stage event is accepted but its new fields are dropped; the poll has no stage fields', async () => {
    assert.equal((await postProgress(STAGE_EVENT)).status, 200);
    const p = await poll();
    assert.equal(p.status, 'building'); assert.equal(p.phase, 'validate'); assert.equal(p.percent, 70);
    for (const k of ['stage', 'stageSource', 'reason', 'notes', 'checkStatus']) assert.equal(k in p, false, k);
});

test('flag off: the poll payload is identical to the old one for every status (no stage, no notes)', () => {
    const now = Date.now(); const createdAt = new Date(now - 30_000).toISOString();
    const entry = { startedAt: now - 30_000, phase: 'fix', detail: 'x', percent: 50, events: [], stage: 'repairing', reason: { code: 'a', message: 'b' }, notes: [{ code: 'c', text: 'd' }] };
    for (const status of ['building', 'ready', 'failed']) {
        const off = I.buildProgressPayload({ status, createdAt, entry, now, realProgress: false });
        for (const k of ['stage', 'stageSource', 'reason', 'notes', 'checkStatus']) assert.equal(k in off, false, `${status} ${k}`);
        assert.deepEqual(off, I.buildProgressPayload({ status, createdAt, entry, now })); // default = env flag = off
    }
});

// ---------- progress: flag on
test('flag on: the worker stage shows on the poll with its source, and the old phase fields still carry the same step', async () => {
    process.env.REAL_PROGRESS_ENABLED = 'true';
    await postProgress({ ...STAGE_EVENT, stage: 'generating', phase: 'generate', percent: 10 });
    let p = await poll();
    assert.equal(p.stage, 'generating'); assert.equal(p.stageSource, 'worker'); assert.equal(p.phase, 'generate');
    await postProgress(STAGE_EVENT);
    p = await poll();
    assert.deepEqual([p.stage, p.phase, p.percent, p.stageSource], ['checking', 'validate', 70, 'worker']);
    await postProgress({ phase: 'fix', stage: 'repairing', percent: 80, detail: 'Fixing 2 problems found while testing' });
    p = await poll();
    assert.deepEqual([p.stage, p.phase, p.detail], ['repairing', 'fix', 'Fixing 2 problems found while testing']);
});

test('flag on: an unknown stage, a reason on a non-failed stage and an over-long or malformed reason are not stored', async () => {
    process.env.REAL_PROGRESS_ENABLED = 'true';
    await postProgress({ phase: 'generate', stage: 'dancing', percent: 10 });
    assert.equal(I.buildProgress.get(PID).stage, undefined);
    await postProgress({ phase: 'validate', stage: 'checking', reason: { code: 'check_failed', message: 'x' }, percent: 20 });
    assert.equal(I.buildProgress.get(PID).stage, 'checking'); assert.equal(I.buildProgress.get(PID).reason, undefined);
    await postProgress({ phase: 'failed', stage: 'failed', reason: { code: 'Bad Code!', message: 'x' } });
    assert.equal(I.buildProgress.get(PID).reason, undefined);
    await postProgress({ phase: 'failed', stage: 'failed', reason: { code: 'timeout', message: `  too   long ${'y'.repeat(500)}` } });
    assert.equal(I.buildProgress.get(PID).reason.message.length, 200); assert.equal(I.buildProgress.get(PID).reason.code, 'timeout');
});

test('flag on: a build with no worker report is "queued" for a moment, then falls back to the timer-derived phase and says it is estimated', async () => {
    process.env.REAL_PROGRESS_ENABLED = 'true';
    row.created_at = row.updated_at = new Date(Date.now() - 2_000).toISOString();
    const early = await poll();
    assert.equal(early.stage, 'queued'); assert.equal(early.stageSource, 'backend');
    row.created_at = row.updated_at = new Date(Date.now() - 90_000).toISOString();
    const later = await poll();
    assert.equal('stage' in later, false); assert.equal(later.stageSource, 'estimated'); assert.equal(later.phase, 'fix'); // the old timer-derived step at 90 s, unchanged
});

test('flag on: a failed build shows the real reason, and the error text is that reason', async () => {
    process.env.REAL_PROGRESS_ENABLED = 'true';
    await postProgress({ phase: 'failed', stage: 'failed', reason: { code: 'check_failed', message: 'The app did not pass its automatic checks, even after one repair attempt.' } });
    row.status = 'failed';
    const p = await poll();
    assert.equal(p.status, 'failed'); assert.equal(p.stage, 'failed'); assert.equal(p.reason.code, 'check_failed');
    assert.equal(p.error, 'The app did not pass its automatic checks, even after one repair attempt.');
    // a failure nobody reported keeps the old wording
    I.buildProgress.clear();
    const bare = await poll();
    assert.equal(bare.stage, 'failed'); assert.equal(bare.stageSource, 'estimated'); assert.equal(bare.error, 'Build failed. Please retry.'); assert.equal('reason' in bare, false);
});

test('progress route still needs the worker secret', async () => {
    process.env.REAL_PROGRESS_ENABLED = 'true';
    assert.equal((await postProgress(STAGE_EVENT, {})).status, 401);
    assert.equal((await postProgress(STAGE_EVENT, { 'x-worker-secret': 'nope' })).status, 401);
});

// ---------- build report
const REPORT = { v: 1, check: { status: 'skipped', reason: 'no_browser_configured' }, image: { used: false, reason: 'model_without_image_input' }, plan: { used: true, items: 3 },
    requirements: [{ id: 'r1', kind: 'button', text: 'has a button', source: 'prompt', status: 'pass', detail: 'ok' }, { id: 'r2', kind: 'zzz', text: 'x'.repeat(300), source: 'weird', status: 'maybe' }] };

test('flag off: a report on the build callback is ignored (nothing stored, the build is saved as before)', async () => {
    const r = await complete({ status: 'ready', bundle: 'QUJD', report: REPORT });
    assert.equal(r.status, 200); assert.equal(reportUpdates().length, 0);
    assert.ok(ops.some((o) => o.op === 'update' && o.payload?.status === 'ready'));
    row.status = 'ready';
    const g = await (await call('GET', `/api/projects/${PID}`)).json();
    assert.equal('buildReport' in g.project, false);
    assert.equal(ops.some((o) => /build_report/.test(String(o.select || ''))), false, 'no extra query when off');
});

test('flag on: the report is checked, stored on the project and returned with it; bad entries are dropped', async () => {
    process.env.BUILD_REPORT_ENABLED = 'true';
    const r = await complete({ status: 'ready', bundle: 'QUJD', report: REPORT });
    assert.equal(r.status, 200); await until(() => reportUpdates().length);
    const w = reportUpdates()[0].payload;
    assert.equal(w.check_status, 'skipped'); assert.equal(w.check_reason, 'no_browser_configured');
    assert.deepEqual(w.build_report.requirements.map((x) => x.id), ['r1']); // the entry with an unknown status is dropped
    assert.deepEqual(w.build_report.image, { used: false, reason: 'model_without_image_input' });
    readRow = { check_status: w.check_status, check_reason: w.check_reason, build_report: w.build_report };
    row.status = 'ready';
    const g = await (await call('GET', `/api/projects/${PID}`)).json();
    assert.equal(g.project.buildReport.checkStatus, 'skipped'); assert.equal(g.project.buildReport.checkReason, 'no_browser_configured');
    assert.equal(g.project.buildReport.requirements.length, 1); assert.equal(g.project.buildReport.planUsed, true);
    const codes = g.project.buildReport.notes.map((n) => n.code);
    assert.deepEqual(codes, ['check_skipped:no_browser_configured', 'image_not_used:model_without_image_input']);
    for (const n of g.project.buildReport.notes) assert.ok(n.text.length > 30 && !/[<>{}]/.test(n.text));
});

test('flag on: the ready poll carries the notes and the browser-check status once', async () => {
    process.env.REAL_PROGRESS_ENABLED = 'true'; process.env.BUILD_REPORT_ENABLED = 'true';
    I.progressStart(PID);
    await complete({ status: 'ready', bundle: 'QUJD', report: REPORT });
    row.status = 'ready';
    const p = await poll();
    assert.equal(p.stage, 'ready'); assert.equal(p.checkStatus, 'skipped'); assert.equal(p.notes.length, 2);
});

test('flag on: a missing column never breaks the build callback or the project read', async () => {
    process.env.BUILD_REPORT_ENABLED = 'true'; missingColumn = true;
    const r = await complete({ status: 'ready', bundle: 'QUJD', report: REPORT });
    assert.equal(r.status, 200);
    assert.ok(ops.some((o) => o.op === 'update' && o.payload?.status === 'ready'), 'the project was still marked ready');
    row.status = 'ready'; readRow = null; // read of the new columns fails
    const g = await call('GET', `/api/projects/${PID}`);
    assert.equal(g.status, 200); assert.equal('buildReport' in (await g.json()).project, false);
});

test('flag on: a callback with no report, or a non-object one, stores nothing', async () => {
    process.env.BUILD_REPORT_ENABLED = 'true';
    await complete({ status: 'ready', bundle: 'QUJD' });
    await complete({ status: 'ready', bundle: 'QUJD', report: 'nope' });
    await complete({ status: 'ready', bundle: 'QUJD', report: { v: 1 } });
    assert.equal(reportUpdates().length, 0);
});

// ---------- plan forwarded to the worker
const gen = (extra = {}) => call('POST', '/api/projects/generate', { prompt: 'a habit tracker with a button', userId: USER, ...extra });
const PLAN = { summary: 'A habit tracker', features: ['add a habit', 'saves every day'], style: 'calm' };

test('plan: the worker request has no plan unless PLAN_USED_ENABLED is on', async () => {
    await (await gen({ plan: PLAN })).text(); await until(() => workerBodies.length);
    assert.equal(workerBodies.length, 1); assert.equal('plan' in workerBodies[0], false);
});

test('plan: with PLAN_USED_ENABLED a valid plan is forwarded (normalised); a malformed or missing one is not', async () => {
    process.env.PLAN_USED_ENABLED = 'true';
    await (await gen({ plan: { ...PLAN, extra: 'ignored', features: [...PLAN.features, 7, '   '] } })).text(); await until(() => workerBodies.length);
    assert.deepEqual(workerBodies[0].plan, { summary: 'A habit tracker', features: ['add a habit', 'saves every day'], style: 'calm' });
    workerBodies = [];
    await (await gen({ plan: { summary: 'x', features: [] } })).text(); await until(() => workerBodies.length);
    assert.equal('plan' in workerBodies[0], false);
    workerBodies = [];
    await (await gen()).text(); await until(() => workerBodies.length);
    assert.equal('plan' in workerBodies[0], false);
});
