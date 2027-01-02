import '../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

// The Android app (2.7.6 and earlier) previews a saved project by asking to deploy it to preview-<first 12 of the project id>.
const PID = '56d9297f-98e7-431f-932e-117c6f8c3473';
const OWN = 'preview-56d9297f-98e';
const AUTO = 'prev-56d9297f';
const ACCOUNTS = { owner: 'owner@example.com', other: 'other@example.com', 'device-1': null };
let project; const writes = []; let deployed = []; let registered = []; let deployStatus = 200;
stubSupabase(supabase, (q) => {
    if (q.op !== 'select') writes.push({ table: q.table, op: q.op, payload: q.payload });
    if (q.table === 'users' && q.op === 'select') { const id = eqOf(q, 'user_id'); return { data: id in ACCOUNTS ? { email: ACCOUNTS[id] } : null, error: null }; }
    if (q.table === 'deployments' && q.op === 'select' && q.single) return { data: null, error: { code: 'PGRST116' } };
    if (q.table === 'projects' && q.op === 'select' && q.single) return { data: project, error: null };
    return { data: null, error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { message: 'bad token', status: 401 } });
const { default: deployRouter } = await import('../../routes/deploy.routes.js');

const realFetch = globalThis.fetch; let srv;
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        deployed.push({ path: u.pathname, ...(opts.body ? JSON.parse(opts.body) : {}) });
        return Promise.resolve(new Response(deployStatus === 200 ? '{}' : '{"error":"boom"}', { status: deployStatus }));
    };
    const app = express(); app.use(express.json());
    app.locals.proxyAdmin = { configured: true, ensureApp: async (a) => { registered.push(a); }, setEnabled: async () => {}, setManifest: async () => {}, copySecrets: async () => ({ copied: 0 }) };
    app.use('/api/deploy', deployRouter);
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const reset = (over = {}) => { writes.length = 0; deployed = []; registered = []; deployStatus = 200; project = { bundle: 'QUJD', creator_id: 'owner', github_repo: null, preview_url: null, published_url: null, ...over }; };
const quiet = async (fn) => { const o = { l: console.log, w: console.warn, e: console.error }; console.log = console.warn = console.error = () => {}; try { return await fn(); } finally { console.log = o.l; console.warn = o.w; console.error = o.e; } };
const ask = (body, token, id = PID) => quiet(async () => {
    const r = await realFetch(`${srv.base}/api/deploy/${id}/deploy`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
});
const preview = (token = 'tok-owner', over = {}) => ask({ userId: 'owner', subdomain: OWN, ...over }, token);

test('own preview: the owner gets the project on its preview address, and nothing is published', async () => {
    reset();
    const r = await preview();
    assert.deepEqual(r, { status: 200, body: { success: true, url: `https://${OWN}.vibebuild.cc` } });
    assert.deepEqual(deployed, [{ path: '/deploy', subdomain: OWN, bundle: 'QUJD' }]);
    assert.deepEqual(writes.filter((w) => w.table !== 'app_events'), [{ table: 'projects', op: 'update', payload: { preview_url: `https://${OWN}.vibebuild.cc` } }]);
    assert.equal(writes.some((w) => w.table === 'app_events'), false, 'a preview is not a publish');
    assert.deepEqual(registered, [OWN]);
});

test('own preview: the preview site the build already made is reused, so no second site appears', async () => {
    reset({ preview_url: `https://${AUTO}.vibebuild.cc` });
    const r = await preview();
    assert.deepEqual(r.body, { success: true, url: `https://${AUTO}.vibebuild.cc` });
    assert.deepEqual(deployed.map((d) => d.subdomain), [AUTO]);
    assert.deepEqual(writes, []);
});

test('own preview: a stored address that is not one of this project\'s preview names is never deployed over', async () => {
    for (const stored of ['https://someone-elses-shop.vibebuild.cc', 'https://prev-aaaaaaaa.vibebuild.cc', 'https://preview-aaaaaaaa-aaa.vibebuild.cc']) {
        reset({ preview_url: stored });
        await preview();
        assert.deepEqual(deployed.map((d) => d.subdomain), [OWN], stored);
    }
});

test('own preview: a published project keeps its published address', async () => {
    reset({ published_url: 'https://my-app.vibebuild.cc' });
    assert.equal((await preview()).status, 200);
    assert.deepEqual(writes.map((w) => w.payload), [{ preview_url: `https://${OWN}.vibebuild.cc` }]);
    // published under the preview name itself (before the name was reserved): refreshed, not turned into a preview that a later publish would delete
    reset({ published_url: `https://${OWN}.vibebuild.cc` });
    assert.equal((await preview()).status, 200);
    assert.deepEqual(writes, []);
});

test('own preview: only the owner\'s own token passes, with no exception for ids that have no account', async () => {
    for (const [token, status] of [[null, 401], ['garbage', 401], ['tok-other', 403]]) {
        reset();
        assert.equal((await preview(token)).status, status, String(token));
        assert.deepEqual([deployed, writes], [[], []]);
    }
    reset();
    assert.equal((await ask({ userId: 'other', subdomain: OWN }, 'tok-other')).status, 403);
    assert.deepEqual([deployed, writes], [[], []]);
    reset({ creator_id: 'device-1' });
    assert.equal((await ask({ userId: 'device-1', subdomain: OWN })).status, 401);
    assert.deepEqual([deployed, writes], [[], []]);
});

test('own preview: every other preview- or prev- name stays reserved', async () => {
    for (const subdomain of [AUTO, 'preview-aaaaaaaa-aaa', 'preview-56d9297f-98e7', 'preview-anything', 'prev-aaaaaaaa']) {
        reset();
        assert.equal((await preview('tok-owner', { subdomain })).status, 400, subdomain);
        assert.deepEqual([deployed, writes], [[], []]);
    }
});

test('own preview: a failed deploy writes nothing', async () => {
    reset(); deployStatus = 500;
    assert.equal((await preview()).status, 500);
    assert.deepEqual([writes, registered], [[], []]);
});

// 29 Dec and 1 Jan: people opened an app from My Apps while it was still being built and tapped Preview. The build had no code yet, the
// answer was a bare 400 "No bundle available", and the app said the preview could not be made (a failure that was not one).
test('own preview / publish: an app still being built answers 409 not_ready with a plain sentence, and nothing is deployed', async () => {
    for (const status of ['building', 'question']) {
        reset({ bundle: null, status });
        const r = await preview();
        assert.equal(r.status, 409, status);
        assert.equal(r.body.code, 'not_ready');
        assert.match(r.body.error, /still being built/);
        assert.deepEqual(deployed, []);
        assert.equal((await ask({ userId: 'owner', subdomain: 'my-new-app' }, 'tok-owner')).body.code, 'not_ready');
    }
    // a finished app with no code at all is still the old 400
    reset({ bundle: null, status: 'ready' });
    assert.equal((await preview()).status, 400);
});
