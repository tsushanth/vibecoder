// The code repo (version history) of a finished build: made by build-complete callbacks and streaming builds alike (linkProjectRepo).
// Before 2026-12-23 callback builds had no repo until the first change, so the Android version chip had nothing to count.
import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
import { _setSink } from '../../lib/failureReporter.js';

const { supabase } = await import('../../config/database.js');
const PID = 'abcdef12-3456-7890-abcd-ef1234567890';

let existingRepo = null;         // github_repo the project row already has
let initBehavior = 'ok';         // ok | http500 | throw | noname
const initCalls = [];            // bodies sent to the worker's /init-repo
const repoUpdates = [];          // { payload, filters } of project updates that set github_repo
const reports = [];
_setSink((r) => reports.push(r));

stubSupabase(supabase, (q) => {
    if (q.table === 'projects' && q.op === 'update' && q.payload && 'github_repo' in q.payload) repoUpdates.push({ payload: q.payload, filters: q.filters });
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: PID }, error: null };
    if (q.table === 'projects' && q.op === 'select' && q.single && eqOf(q, 'id') === PID) return { data: { id: PID, github_repo: existingRepo }, error: null };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: router, linkProjectRepo } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch;
let srv;
before(async () => {
    globalThis.fetch = async (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/init-repo') {
            initCalls.push(JSON.parse(opts.body));
            if (opts.headers?.['x-worker-secret'] !== process.env.WORKER_SECRET) return new Response('{}', { status: 401 });
            if (initBehavior === 'throw') throw new TypeError('fetch failed');
            if (initBehavior === 'http500') return new Response('{"error":"boom"}', { status: 500, headers: { 'content-type': 'application/json' } });
            const body = initBehavior === 'noname' ? { success: true } : { success: true, repoName: `app-${PID}`, commitSha: 'c0ffee' };
            return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (u.pathname === '/deploy') return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
        return new Response('', { status: 500 }); // screenshot service and anything else
    };
    const app = express(); app.use(express.json({ limit: '5mb' })); app.use('/api/projects', router);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; _setSink(null); await srv.close(); });

const reset = () => { existingRepo = null; initBehavior = 'ok'; initCalls.length = 0; repoUpdates.length = 0; reports.length = 0; };
const quiet = async (fn) => { const w = console.warn, l = console.log, e = console.error; console.warn = console.log = console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; console.error = e; } };
const waitFor = async (pred, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 30)); } return pred(); };
const settle = () => new Promise((r) => setTimeout(r, 300));
const buildComplete = (body) => realFetch(`${srv.base}/api/projects/${PID}/build-complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: process.env.WORKER_SECRET, ...body }) });
const repoReports = () => reports.filter((r) => r.flow === 'repo_init_failed');

test('build-complete: a finished build gets its code repo and the name is saved on the project', async () => {
    reset();
    const r = await quiet(() => buildComplete({ bundle: 'QUJD', status: 'ready' }));
    assert.equal(r.status, 200);
    assert.ok(await waitFor(() => repoUpdates.length === 1), 'github_repo must be saved');
    assert.deepEqual(initCalls, [{ projectId: PID, bundle: 'QUJD' }]);
    assert.deepEqual(repoUpdates[0].payload, { github_repo: `app-${PID}` });
    assert.ok(repoUpdates[0].filters.some((f) => f[0] === 'eq' && f[1] === 'id' && f[2] === PID));
    assert.ok(repoUpdates[0].filters.some((f) => f[0] === 'is' && f[1] === 'github_repo' && f[2] === null), 'never overwrites a repo recorded meanwhile');
    assert.deepEqual(repoReports(), []);
});

test('build-complete: a project that already has a repo is left alone (idempotent)', async () => {
    reset(); existingRepo = `app-${PID}`;
    assert.equal((await quiet(() => buildComplete({ bundle: 'QUJD', status: 'ready' }))).status, 200);
    await settle();
    assert.deepEqual(initCalls, []);
    assert.deepEqual(repoUpdates, []);
});

for (const [behavior, why] of [['http500', 'the worker refuses'], ['throw', 'the worker cannot be reached'], ['noname', 'the worker sends no repo name']]) {
    test(`build-complete: when ${why}, the build still succeeds and the failure is reported`, async () => {
        reset(); initBehavior = behavior;
        const r = await quiet(() => buildComplete({ bundle: 'QUJD', status: 'ready' }));
        assert.equal(r.status, 200);
        assert.ok(await quiet(() => waitFor(() => repoReports().length === 1)), 'repo_init_failed must be reported');
        assert.equal(repoReports()[0].context.path, 'build-complete');
        assert.deepEqual(repoUpdates, []);
    });
}

test('build-complete: a failed build, a question, or a wrong secret makes no repo', async () => {
    reset();
    await quiet(() => buildComplete({ status: 'failed', error: 'x' }));
    assert.equal((await quiet(() => realFetch(`${srv.base}/api/projects/${PID}/build-complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: 'wrong', bundle: 'QUJD', status: 'ready' }) }))).status, 401);
    await settle();
    assert.deepEqual(initCalls, []);
});

test('linkProjectRepo: never throws and says what happened', async () => {
    reset();
    assert.deepEqual(await quiet(() => linkProjectRepo(PID, 'QUJD', 'generate')), { repoName: `app-${PID}` });
    existingRepo = 'app-x';
    assert.deepEqual(await quiet(() => linkProjectRepo(PID, 'QUJD', 'generate')), { skipped: true });
    existingRepo = null; initBehavior = 'throw';
    assert.deepEqual(await quiet(() => linkProjectRepo(PID, 'QUJD', 'generate')), { failed: true });
    assert.equal(repoReports().at(-1).context.path, 'generate');
});
