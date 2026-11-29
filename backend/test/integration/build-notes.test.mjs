import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1'; // the event recorder is off under NODE_ENV=test unless a test opts in
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';

let workerBundle = 'QUJD';
let revertMode = false;
let workerNotes; let workerExtra = {};
const { supabase } = await import('../../config/database.js');

const PID = 'abcdef12-3456-7890-abcd-ef1234567890';
const writes = []; const events = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'projects' && q.op === 'update') writes.push(q.payload);
    if (q.table === 'app_events' && q.op === 'insert') events.push(q.payload);
    if (q.table === 'projects' && q.op === 'insert') return { data: { id: PID }, error: null };
    if (revertMode && q.table === 'projects' && q.single) return { data: { id: PID, creator_id: 'owner-1', github_repo: 'repo-x', preview_url: `https://prev-${PID.substring(0, 8)}.vibebuild.cc`, published_url: null }, error: null };
    if (q.single) return { data: null, error: { code: 'PGRST116' } };
    return { data: [], error: null };
});
const { default: router } = await import('../../routes/projects.routes.js');
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token' } }); // each caller authenticates as the user it claims to be

const realFetch = globalThis.fetch;
let deployOk = true;
const calls = []; let behavior = {};
const fakeProxy = () => ({ configured: true, ensureApp: async (a) => { calls.push(['ensure', a]); if (behavior.ensure) throw behavior.ensure; }, setEnabled: async (a, e) => { calls.push(['enabled', a, e]); if (behavior.enabled) throw behavior.enabled; }, setManifest: async (a, m) => { calls.push(['manifest', a, m]); }, copySecrets: async (to, from, o) => { calls.push(['copy', to, from, o]); return { copied: 0 }; }, setJobs: async (a, spec) => { calls.push(['jobs', a, spec]); if (behavior.jobs) throw behavior.jobs; return { jobs: 1, warnings: [] }; } });
const sseResult = (extra = {}) => `data: ${JSON.stringify({ type: 'result', success: true, bundle: workerBundle, bundleSize: 3, files: [{ path: 'index.html', size: 3 }], generationTime: '1.0', quality: { criticalIssues: 0 }, ...extra })}\n\n`;
let srv;
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        if (u.pathname === '/generate') return Promise.resolve(new Response(sseResult({ ...workerExtra, ...(workerNotes ? { notes: workerNotes } : {}) }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
        if (u.pathname === '/revert') return Promise.resolve(new Response(JSON.stringify({ bundle: workerBundle, bundleSize: 3 }), { status: 200, headers: { 'content-type': 'application/json' } }));
        if (u.pathname === '/deploy') return Promise.resolve(new Response(deployOk ? '{}' : '{"error":"boom"}', { status: deployOk ? 200 : 500, headers: { 'content-type': 'application/json' } }));
        return Promise.resolve(new Response('', { status: 500 })); // screenshot service and anything else
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json({ limit: '5mb' })); app.locals.proxyAdmin = fakeProxy(); app.use('/api/projects', router);
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 150));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const reset = () => { calls.length = 0; behavior = {}; deployOk = true; workerBundle = 'QUJD'; revertMode = false; };
const quiet = async (fn) => { const w = console.warn, l = console.log, e = console.error; console.warn = console.log = console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; console.error = e; } };
const waitFor = async (pred, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await new Promise((r) => setTimeout(r, 40)); } return pred(); };
const buildComplete = (body) => realFetch(`${srv.base}/api/projects/${PID}/build-complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: process.env.WORKER_SECRET, ...body }) });


test('generate (stream): the notes the worker sends reach the creator with the result, cleaned; no notes means the result is what it was', async () => {
    reset(); workerNotes = [{ code: 'device', text: 'Data stays on this phone.' }, { code: 'evil', text: 'x' }, { code: 'push', text: '<b>No push.</b>' }];
    let r = await quiet(() => realFetch(`${srv.base}/api/projects/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'a small counter app please', userId: 'user-1', stream: true }) }));
    let evts = (await r.text()).split('\n\n').filter((x) => x.startsWith('data: ')).map((x) => JSON.parse(x.slice(6)));
    let result = evts.find((e) => e.type === 'result');
    assert.deepEqual(result.notes, [{ code: 'device', text: 'Data stays on this phone.' }, { code: 'push', text: 'No push.' }]);
    workerNotes = undefined;
    r = await quiet(() => realFetch(`${srv.base}/api/projects/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'another small counter app', userId: 'user-2', stream: true }) }));
    evts = (await r.text()).split('\n\n').filter((x) => x.startsWith('data: ')).map((x) => JSON.parse(x.slice(6)));
    result = evts.find((e) => e.type === 'result');
    assert.ok(result && !('notes' in result));
});

test('build-complete (the callback path of current clients): the notes are stored with the project and the measures go to the build_ready event path', async () => {
    reset(); writes.length = 0;
    const r = await quiet(() => buildComplete({ bundle: 'QUJD', status: 'ready', capability: 'device_only', usesPlatform: false, needsBackend: true, findings: ['backend.fake_login', 'junk'], notes: [{ code: 'device', text: 'Data stays on this phone.' }, { code: 'evil', text: 'x' }] }));
    assert.equal(r.status, 200);
    assert.ok(await waitFor(() => writes.some((w) => w.build_notes)));
    assert.deepEqual(writes.find((w) => w.build_notes).build_notes, [{ code: 'device', text: 'Data stays on this phone.' }]);
    writes.length = 0;
    assert.equal((await quiet(() => buildComplete({ bundle: 'QUJD', status: 'ready' }))).status, 200);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!writes.some((w) => 'build_notes' in w), 'no notes, no write');
});

test('generate (stream): build_ready carries backend_mode, uses_platform, needs_backend and the finding ids (codes only)', async () => {
    reset(); events.length = 0; workerNotes = undefined;
    workerExtra = { capability: 'device_only', smoke: 'ok', usesPlatform: false, needsBackend: true, findings: ['backend.fake_login', 'free text'] };
    try {
        const r = await quiet(() => realFetch(`${srv.base}/api/projects/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'a small counter app please', userId: 'user-9', stream: true }) }));
        await r.text();
        assert.ok(await waitFor(() => events.some((e) => e.event === 'build_ready')));
        const props = events.find((e) => e.event === 'build_ready').props;
        assert.equal(props.backend_mode, 'device_only'); assert.equal(props.smoke, 'ok'); assert.equal(props.uses_platform, false); assert.equal(props.needs_backend, true);
        assert.deepEqual(props.findings, ['backend.fake_login']);
    } finally { workerExtra = {}; }
});
