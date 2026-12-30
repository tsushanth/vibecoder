// Quick edit end to end through the real router. The worker and the deploy server are fakes; nothing reaches a database or a model.
import '../helpers/env.mjs';
process.env.APP_EVENTS_TEST = '1';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

const OWNER = 'owner-1', STRANGER = 'stranger-2';
const ID = '66666666-6666-4666-8666-666666666666';
const NOREPO = '77777777-7777-4777-8777-777777777777';
const rows = {
    [ID]: { id: ID, title: 'Shop', creator_id: OWNER, is_public: true, github_repo: 'app-666', updated_at: 't1', preview_url: 'https://prev-abc.vibebuild.cc', published_url: 'https://shop.vibebuild.cc' },
    [NOREPO]: { id: NOREPO, title: 'Old', creator_id: OWNER, is_public: false, github_repo: null, updated_at: 't1' },
};
const emitted = [], updates = [];
stubSupabase(supabase, (q) => {
    if (q.table === 'app_events') { emitted.push(q.payload); return { data: null, error: null }; }
    if (q.table === 'projects' && q.op === 'update') { updates.push({ id: eqOf(q, 'id'), ...q.payload }); return { data: null, error: null }; }
    if (q.table === 'projects' && q.single) { const r = rows[eqOf(q, 'id')]; return r ? { data: r, error: null } : { data: null, error: { code: 'PGRST116' } }; }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => {
    t = String(t);
    if (t.startsWith('tok-')) return { data: { user: { id: t.slice(4), created_at: '2020-01-01T00:00:00.000Z' } }, error: null };
    return { data: { user: null }, error: { status: 401, message: 'bad token' } };
};
const { default: router, saveAndRedeploy, subdomainsOf } = await import('../../routes/quickEdit.routes.js');
const { _resetUserWindow } = await import('../../routes/codeAccess.routes.js');
const { _clearAuthCache } = await import('../../lib/verifiedUser.js');

const realFetch = globalThis.fetch;
let srv, calls, workerReply, deployFileStatus = 200;
before(async () => {
    globalThis.fetch = async (url, o = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, o);
        calls.push({ host: u.hostname, path: u.pathname, body: JSON.parse(o.body || '{}') });
        if (u.pathname === '/quick-edit') return workerReply();
        if (u.pathname === '/deploy') return new Response('{}', { status: 200 });
        if (u.pathname === '/deploy-file') return new Response('{}', { status: deployFileStatus });
        return new Response('{}', { status: 200 });
    };
    const app = express(); app.set('trust proxy', true); app.use(express.json()); app.use('/api/projects', router);
    app.use((req, res) => res.status(404).json({ fallthrough: true }));
    srv = await listen(app);
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
beforeEach(() => {
    calls = []; deployFileStatus = 200; emitted.length = 0; updates.length = 0; _resetUserWindow(); _clearAuthCache(); process.env.QUICK_EDIT_ENABLED = 'true';
    workerReply = () => new Response(JSON.stringify({ success: true, file: 'index.html', page: 'PGgxPg==', commitSha: 'a'.repeat(40), bundle: 'QkFTRTY0', bundleSize: 6 }), { status: 200, headers: { 'content-type': 'application/json' } });
});

let ipN = 0;
const quiet = async (fn) => { const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {}; try { return await fn(); } finally { console.error = e; console.warn = w; } };
const post = (id, body, token) => quiet(() => realFetch(`${srv.base}/api/projects/${id}/quick-edit`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Forwarded-For': `10.8.0.${++ipN % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
const EDIT = { element: { tag: 'h1', text: 'Fresh bread' }, set: { text: 'Fresh cakes', fontSize: 40 } };

test('switch off: the path falls through and nothing is contacted', async () => {
    delete process.env.QUICK_EDIT_ENABLED;
    const r = await post(ID, EDIT, `tok-${OWNER}`);
    assert.equal(r.status, 404);
    assert.equal((await r.json()).fallthrough, true);
    assert.equal(calls.length, 0);
});

test('switch off with a test list: only listed accounts reach the route', async () => {
    delete process.env.QUICK_EDIT_ENABLED;
    process.env.QUICK_EDIT_TEST_USERS = ' someone-else , ' + OWNER;
    try {
        assert.equal((await post(ID, EDIT, `tok-${OWNER}`)).status, 200);
        process.env.QUICK_EDIT_TEST_USERS = 'someone-else';
        calls = [];
        assert.equal((await post(ID, EDIT, `tok-${OWNER}`)).status, 404);
        assert.equal(calls.length, 0);
    } finally { delete process.env.QUICK_EDIT_TEST_USERS; }
});

test('owner: the worker edits, the bundle is saved and both addresses are redeployed', async () => {
    const r = await post(ID, EDIT, `tok-${OWNER}`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.success, true);
    assert.equal(j.commitSha, 'a'.repeat(40));
    const w = calls.find((c) => c.path === '/quick-edit');
    assert.deepEqual(w.body, { projectId: ID, repoName: 'app-666', element: { tag: 'h1', text: 'Fresh bread' }, set: { text: 'Fresh cakes', fontSize: 40 } });
    await new Promise((r) => setTimeout(r, 50)); // the published address is updated in the background
    assert.deepEqual(calls.filter((c) => c.path === '/deploy-file').map((c) => [c.body.subdomain, c.body.path, c.body.data]), [['prev-abc', 'index.html', 'PGgxPg=='], ['shop', 'index.html', 'PGgxPg==']]);
    assert.equal(calls.filter((c) => c.path === '/deploy').length, 0);
    assert.equal(updates[0].bundle, 'QkFTRTY0');
    assert.equal(updates[0].published_commit, 'a'.repeat(40));
    const ev = emitted.flat().find((e) => e.event_name === 'quick_edit' || e.event === 'quick_edit');
    assert.ok(ev, 'quick_edit event');
});

test('a deploy server without the single-page route: the whole bundle is deployed', async () => {
    deployFileStatus = 404;
    assert.equal((await post(ID, EDIT, `tok-${OWNER}`)).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(calls.filter((c) => c.path === '/deploy').map((c) => c.body.subdomain), ['prev-abc', 'shop']);
});

test('not editable: 409 with the code, nothing saved', async () => {
    workerReply = () => new Response(JSON.stringify({ error: 'not_editable', code: 'not_editable' }), { status: 409 });
    const r = await post(ID, EDIT, `tok-${OWNER}`);
    assert.equal(r.status, 409);
    assert.equal((await r.json()).code, 'not_editable');
    assert.equal(updates.length, 0);
    assert.equal(calls.filter((c) => c.path === '/deploy').length, 0);
});

test('unchanged: nothing saved or redeployed', async () => {
    workerReply = () => new Response(JSON.stringify({ success: true, unchanged: true }), { status: 200 });
    const r = await post(ID, EDIT, `tok-${OWNER}`);
    assert.deepEqual(await r.json(), { success: true, unchanged: true });
    assert.equal(updates.length, 0);
});

test('worker failure: 502 save_failed', async () => {
    workerReply = () => new Response(JSON.stringify({ code: 'save_failed' }), { status: 500 });
    const r = await post(ID, EDIT, `tok-${OWNER}`);
    assert.equal(r.status, 502);
    assert.equal((await r.json()).code, 'save_failed');
    assert.equal(updates.length, 0);
});

test('not the owner, signed out, bad body, no repository', async () => {
    assert.equal((await post(ID, EDIT, `tok-${STRANGER}`)).status, 404); // a listed app: readable, but not editable by others
    assert.equal((await post(ID, EDIT)).status, 401);
    assert.equal((await post(ID, { element: { tag: 'h1' }, set: {} }, `tok-${OWNER}`)).status, 400);
    assert.equal((await post(NOREPO, EDIT, `tok-${OWNER}`)).status, 409);
    assert.equal(calls.length, 0);
});

test('helpers', async () => {
    assert.deepEqual(subdomainsOf({ preview_url: 'https://a.vibebuild.cc', published_url: 'https://a.vibebuild.cc/' }), ['a']);
    assert.deepEqual(subdomainsOf(null), []);
    const db = { from: () => ({ update: () => ({ eq: async () => ({ error: { message: 'x' } }) }) }) };
    await assert.rejects(saveAndRedeploy({ id: ID, bundle: 'b', commitSha: 'c', db }), /bundle_save_failed/);
});
