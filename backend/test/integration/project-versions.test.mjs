import './../helpers/env.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
const { supabase } = await import('../../config/database.js');

const rows = {
    'with-repo': { id: 'with-repo', github_repo: 'app-with-repo', creator_id: 'owner-1' },
    'legacy-repo': { id: 'legacy-repo', github_repo: 'app-legacy-repo', creator_id: 'owner-1' },
    'no-repo': { id: 'no-repo', github_repo: null, creator_id: 'owner-1' },
    'anon-app': { id: 'anon-app', github_repo: 'app-anon', creator_id: 'device-1' },
};
let dbError = false;
stubSupabase(supabase, (q) => {
    if (q.table === 'users') return { data: eqOf(q, 'user_id') === 'owner-1' ? { email: 'o@example.com' } : null, error: null };
    if (q.table !== 'projects') return { data: [], error: null };
    if (q.single) {
        if (dbError) return { data: null, error: { code: 'XX000' } };
        const r = rows[eqOf(q, 'id')];
        return r ? { data: r, error: null } : { data: null, error: { code: 'PGRST116' } };
    }
    return { data: [], error: null };
});
supabase.auth.getUser = async (t) => (String(t).startsWith('tok-') ? { data: { user: { id: String(t).slice(4) } }, error: null } : { data: { user: null }, error: { status: 401, message: 'bad' } });
const { default: router } = await import('../../routes/projects.routes.js');

const realFetch = globalThis.fetch;
let worker, srv;
before(async () => {
    globalThis.fetch = (url, opts = {}) => {
        const u = new URL(String(url));
        if (u.hostname === '127.0.0.1') return realFetch(url, opts);
        return worker(u, opts);
    };
    const app = express(); app.use(express.json()); app.use('/api/projects', router);
    srv = await listen(app);
    await new Promise((r) => setTimeout(r, 100));
});
after(async () => { globalThis.fetch = realFetch; await srv.close(); });
const get = (id, token = 'tok-owner-1') => realFetch(`${srv.base}/api/projects/${id}/versions`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const quiet = async (fn) => { const e = console.error, w = console.warn, l = console.log; console.error = console.warn = console.log = () => {}; try { return await fn(); } finally { console.error = e; console.warn = w; console.log = l; } };

test('versions: returns the worker commit list', async () => {
    worker = () => new Response(JSON.stringify({ success: true, versions: [{ sha: 'abc' }] }), { status: 200 });
    const r = await quiet(() => get('with-repo'));
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.deepEqual(b, { success: true, versions: [{ sha: 'abc' }], hasRepo: true });
});

test('versions: a repo the worker cannot read (older repos live in another GitHub org, worker answers 500) is an empty history, not a 500', async () => {
    worker = () => new Response(JSON.stringify({ error: 'Failed to fetch version history' }), { status: 500 });
    const r = await quiet(() => get('legacy-repo'));
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.success, true); assert.deepEqual(b.versions, []); assert.equal(b.hasRepo, true); assert.equal(b.unavailable, true);
});

test('versions: an unreachable worker is also an empty history', async () => {
    worker = () => { throw new TypeError('fetch failed'); };
    const r = await quiet(() => get('with-repo'));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).unavailable, true);
});

test('versions: no repo, unknown project and database failure keep their answers', async () => {
    worker = () => { throw new Error('worker must not be called'); };
    assert.deepEqual(await (await quiet(() => get('no-repo'))).json(), { success: true, versions: [], hasRepo: false });
    assert.equal((await quiet(() => get('missing'))).status, 404);
});

test('versions: creator only (the history holds every change request); an anonymous creator id keeps working', async () => {
    let called = 0;
    worker = () => { called += 1; return new Response(JSON.stringify({ success: true, versions: [{ sha: 'abc', message: 'my secret plan' }] }), { status: 200 }); };
    assert.equal((await quiet(() => get('with-repo', null))).status, 401);
    assert.equal((await quiet(() => get('with-repo', 'tok-stranger'))).status, 403);
    assert.equal(called, 0, 'nothing is read for a stranger');
    assert.equal((await quiet(() => get('anon-app', null))).status, 200);
    assert.equal((await quiet(() => get('anon-app', 'tok-stranger'))).status, 403);
});

test('version preview: creator only, a bad id refused, the worker asked for that version, nothing else', async () => {
    const SHA = 'a'.repeat(40);
    let asked = null;
    worker = (u) => { asked = u; return new Response(JSON.stringify({ success: true, bundle: 'UEsOLD' }), { status: 200 }); };
    const pv = (id, sha, token = 'tok-owner-1') => quiet(() => realFetch(`${srv.base}/api/projects/${id}/versions/${sha}/bundle`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
    assert.equal((await pv('with-repo', 'nope')).status, 400);
    assert.equal((await pv('with-repo', SHA, null)).status, 401);
    assert.equal((await pv('with-repo', SHA, 'tok-stranger')).status, 403);
    assert.equal(asked, null);
    const r = await pv('with-repo', SHA);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { success: true, sha: SHA, bundle: 'UEsOLD' });
    assert.equal(asked.pathname, '/bundle/app-with-repo'); assert.equal(asked.searchParams.get('sha'), SHA);
    worker = () => new Response('{}', { status: 404 });
    assert.equal((await pv('with-repo', SHA)).status, 404);
    worker = () => { throw new TypeError('fetch failed'); };
    assert.equal((await pv('with-repo', SHA)).status, 503);
    assert.equal((await pv('no-repo', SHA)).status, 404);
    process.env.VERSION_PREVIEW_ENABLED = 'false';
    assert.equal((await pv('with-repo', SHA)).status, 404);
    delete process.env.VERSION_PREVIEW_ENABLED;
});
