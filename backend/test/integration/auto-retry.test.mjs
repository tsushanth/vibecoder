import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
process.env.AUTO_RETRY_BACKOFF_MS = '0,0';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// Automatic retry (lib/autoRetry.js): off -> exactly as before; on -> a failed change or new build is sent again quietly, every failed
// try is recorded, and the person sees the worker's error only when no try is left.
const USER = '11111111-2222-3333-4444-555555555555';
const PID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let events = [], ops = [];
stubSupabase(supabase, (q) => {
    ops.push({ table: q.table, op: q.op, payload: q.payload });
    if (q.table === 'app_events' && q.op === 'insert') { events.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'users' && q.op === 'upsert') return { data: { user_id: q.payload.user_id }, error: null };
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: PID }, error: null };
    if (q.table === 'projects' && q.op === 'select' && q.single) {
        if (q.maybe) return eqOf(q, 'id') === PID ? { data: { id: PID }, error: null } : { data: null, error: null };
        return { data: { id: PID, creator_id: USER, bundle: 'QUJD', github_repo: 'repo-1', preview_url: null, initial_prompt: 'p', status: 'building' }, error: null };
    }
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: projects, _buildJobsForTests } = await import('../../routes/projects.routes.js');
const { appEvents } = await import('../../lib/appEventsInstance.js');

const realFetch = globalThis.fetch; let worker, srv, sent = [];
const sse = (...evts) => new Response(evts.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
before(async () => {
    globalThis.fetch = (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        if (u.hostname === 'worker.test') { sent.push({ path: u.pathname, body: o.body ? JSON.parse(o.body) : null }); return Promise.resolve().then(() => worker(u, o, sent.length)); }
        return Promise.resolve(new Response('{}', { status: 200 }));
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', projects); app.locals.verifyUser = async () => USER;
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => { appEvents._resetForTests(); events = []; ops = []; sent = []; _buildJobsForTests.clear(); delete process.env.AUTO_RETRY_ENABLED; delete process.env.AUTO_RETRY_MAX_TRIES; });
const quiet = async (fn) => { const e = console.error, l = console.log, w = console.warn; console.error = console.log = console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; console.warn = w; } };
let ip = 0;
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad token' } });
const call = (p, body) => quiet(() => realFetch(`${srv.base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 test', 'x-forwarded-for': `10.9.0.${++ip}`, authorization: `Bearer tok-${USER}` }, body: JSON.stringify(body) }));
const until = async (fn) => { for (let i = 0; i < 150 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 30)); };
const of = (name) => events.filter((e) => e.event === name);
const tweaks = () => sent.filter((s) => s.path === '/tweak');
const streamOf = (text) => text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
const tweak = async () => { const t = await (await call(`/api/projects/${PID}/tweak`, { userId: USER, tweakDescription: `make the button blue ${++ip}` })).text(); if (process.env.DBG) console.error("RESP", t.slice(0, 400), JSON.stringify(sent)); return streamOf(t); };
const FAIL = { type: 'error', error: 'This change took too long and was not made. Your app is unchanged.', committed: false, cause: 'timeout', costUsd: 0.01 };
const OK = { type: 'result', bundle: 'QUJD', commitSha: 'abc' };

test('tweak, switch off: one try, the error reaches the person, tweak_failed, no auto_retry', async () => {
    worker = (u) => (u.pathname === '/tweak' ? sse(FAIL) : new Response('{}', { status: 200 }));
    const out = await tweak(); await until(() => of('tweak_failed').length);
    assert.equal(tweaks().length, 1);
    assert.deepEqual(out.filter((e) => e.type === 'error').map((e) => e.error), [FAIL.error]);
    assert.equal(of('auto_retry').length, 0); assert.equal(of('tweak_failed')[0].props.error_code, 'WORKER_ERROR');
    assert.equal(of('tweak_failed')[0].props.fail_cause, 'timeout'); assert.equal(of('tweak_failed')[0].props.attempt, 1);
});

test('tweak, switch on: failed then ok -> the person sees no error, the retry starts with another model, the failure is recorded', async () => {
    process.env.AUTO_RETRY_ENABLED = 'true';
    worker = (u, o, n) => (u.pathname !== '/tweak' ? new Response('{}', { status: 200 }) : tweaks().length === 1 ? sse({ type: 'status', progressPercent: 50 }, FAIL) : sse({ type: 'status', progressPercent: 5 }, OK));
    const out = await tweak(); await until(() => of('tweak_ready').length);
    assert.equal(tweaks().length, 2);
    assert.equal(tweaks()[0].body.retryAttempt, undefined); assert.equal(tweaks()[1].body.retryAttempt, 1);
    assert.equal(tweaks()[1].body.tweakDescription, tweaks()[0].body.tweakDescription);
    assert.equal(out.filter((e) => e.type === 'error').length, 0);
    assert.equal(out.filter((e) => e.type === 'result').length, 1);
    assert.deepEqual(out.filter((e) => e.type === 'status').map((e) => e.progressPercent), [50, 50]); // never goes backwards
    assert.equal(of('auto_retry').length, 1);
    assert.deepEqual({ ...of('auto_retry')[0].props, duration_ms: 0 }, { build_kind: 'tweak', error_code: 'WORKER_ERROR', fail_cause: 'timeout', attempt: 1, duration_ms: 0, source: 'web' });
    assert.equal(of('tweak_failed').length, 0); assert.equal(of('tweak_ready')[0].props.attempt, 2);
});

test('tweak, switch on: every try fails -> 3 tries, one error at the end with the worker words', async () => {
    process.env.AUTO_RETRY_ENABLED = 'true';
    worker = (u) => (u.pathname === '/tweak' ? sse(FAIL) : new Response('{}', { status: 200 }));
    const out = await tweak(); await until(() => of('tweak_failed').length);
    assert.equal(tweaks().length, 3);
    assert.deepEqual(out.filter((e) => e.type === 'error').map((e) => e.error), [FAIL.error]);
    assert.deepEqual(of('auto_retry').map((e) => e.props.attempt), [1, 2]);
    assert.equal(of('tweak_failed').length, 1); assert.equal(of('tweak_failed')[0].props.attempt, 3);
});

test('tweak, switch on: a change that reached the app (committed) or a quota answer is not tried again', async () => {
    process.env.AUTO_RETRY_ENABLED = 'true';
    worker = (u) => (u.pathname === '/tweak' ? sse({ ...FAIL, committed: true }) : new Response('{}', { status: 200 }));
    await tweak(); await until(() => of('tweak_failed').length);
    assert.equal(tweaks().length, 1); assert.equal(of('auto_retry').length, 0);
    events = []; sent = [];
    worker = (u) => (u.pathname === '/tweak' ? sse({ type: 'error', error: 'AI usage limit reached. Please try again later.', committed: false }) : new Response('{}', { status: 200 }));
    await tweak(); await until(() => of('tweak_failed').length);
    assert.equal(tweaks().length, 1);
});

test('new build (async), switch on: a failed callback sends the same build again; the project fails only after the last try', async () => {
    process.env.AUTO_RETRY_ENABLED = 'true'; process.env.AUTO_RETRY_MAX_TRIES = '2';
    worker = () => new Response(JSON.stringify({ success: true }), { status: 202, headers: { 'content-type': 'application/json' } });
    await (await call('/api/projects/generate', { prompt: 'a habit tracker with streaks', userId: USER })).text();
    await until(() => sent.some((s) => s.path === '/generate'));
    const gens = () => sent.filter((s) => s.path === '/generate');
    assert.equal(gens().length, 1);
    const failedWrites = () => ops.filter((o) => o.table === 'projects' && o.op === 'update' && o.payload?.status === 'failed');
    const cb = (extra = {}) => call(`/api/projects/${PID}/build-complete`, { status: 'failed', error: 'No app files were created.', userId: USER, secret: 'test-worker-secret', cause: 'check_failed', costUsd: 0.012, ...extra });
    const r1 = await (await cb()).json();
    assert.equal(r1.retrying, true);
    await until(() => gens().length === 2);
    assert.equal(gens()[1].body.retryAttempt, 1); assert.equal(gens()[1].body.prompt, gens()[0].body.prompt);
    assert.equal(failedWrites().length, 0); // still building for the person
    assert.equal(of('auto_retry')[0].props.build_kind, 'new'); assert.equal(of('auto_retry')[0].props.fail_cause, 'check_failed');
    const r2 = await (await cb()).json();
    assert.equal(r2.retrying, undefined);
    await until(() => failedWrites().length);
    assert.equal(failedWrites().length, 1); assert.equal(gens().length, 2);
    await until(() => ops.some((o) => o.payload && 'error_reason' in o.payload));
    assert.match(ops.find((o) => o.payload && 'error_reason' in o.payload).payload.error_reason, /^WORKER_ERROR: check_failed: No app files were created/); // the cause is kept
});

test('new build (async), switch off: a failed callback fails the project at once, nothing is sent again', async () => {
    worker = () => new Response(JSON.stringify({ success: true }), { status: 202, headers: { 'content-type': 'application/json' } });
    await (await call('/api/projects/generate', { prompt: 'a habit tracker with streaks', userId: USER })).text();
    await until(() => sent.some((s) => s.path === '/generate'));
    await call(`/api/projects/${PID}/build-complete`, { status: 'failed', error: 'No app files were created.', userId: USER, secret: 'test-worker-secret' });
    await until(() => ops.some((o) => o.payload?.status === 'failed'));
    assert.equal(sent.filter((s) => s.path === '/generate').length, 1); assert.equal(of('auto_retry').length, 0);
});
