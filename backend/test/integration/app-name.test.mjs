// Publishing under a name: which names a project may publish under, and what happens when that cannot be checked.
import '../helpers/env.mjs';
import '../helpers/legacyTiers.mjs';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { listen } from '../helpers/http.mjs';
import { stubSupabase, eqOf } from '../helpers/supabaseStub.mjs';
import { ProxyAdminError } from '../../services/proxyAdmin.js';
import { heldByAnotherProject } from '../../lib/appName.js';

const { supabase } = await import('../../config/database.js');
const NONE = { data: null, error: { code: 'PGRST116' } };
const BROKEN = { data: null, error: { code: '57P01' } };
const PROJECT = 'proj-1';
const state = {};
const reset = () => Object.assign(state, { records: [], publishedUrl: null, otherPublished: [], breakRead: null, upsertError: null, getApp: null, calls: [], sent: 0 });

const handler = (q) => {
    if (q.table === 'deployments' && q.op === 'upsert') return { data: null, error: state.upsertError };
    if (q.table === 'deployments' && q.op === 'select') {
        const others = q.filters.find((f) => f[0] === 'neq' && f[1] === 'project_id')?.[2];
        const kind = others ? 'held' : 'own';
        if (state.breakRead === kind) return BROKEN;
        const rows = state.records.filter((r) => r.subdomain === eqOf(q, 'subdomain') && (others ? r.project_id !== others : r.project_id === eqOf(q, 'project_id')));
        if (!q.single) return { data: rows, error: null };
        return rows[0] ? { data: rows[0], error: null } : NONE;
    }
    if (q.table === 'projects' && q.op === 'select' && q.single) return { data: { bundle: 'QUJD', creator_id: 'owner-1', github_repo: null, preview_url: null, published_url: state.publishedUrl }, error: null };
    if (q.table === 'projects' && q.op === 'select' && q.filters.some((f) => f[0] === 'in' && f[1] === 'published_url')) {
        if (state.breakRead === 'published') return BROKEN;
        const urls = q.filters.find((f) => f[0] === 'in')[2];
        return { data: state.otherPublished.filter((u) => urls.includes(u)).map(() => ({ id: 'proj-2' })), error: null };
    }
    return { data: null, error: null };
};
const unstub = stubSupabase(supabase, handler);
const { default: router } = await import('../../routes/deploy.routes.js');

const proxy = {
    configured: true,
    getApp: async (a) => { state.calls.push(['get', a]); if (state.getApp) return state.getApp(); throw new ProxyAdminError(404, 'unknown_app'); },
    ensureApp: async (a) => { state.calls.push(['ensure', a]); },
    setEnabled: async (a) => { state.calls.push(['enabled', a]); },
    setManifest: async () => {}, copySecrets: async () => ({ copied: 0 }),
    getLimits: async (a) => { state.calls.push(['limits', a]); return { defaults: {}, overrides: {} }; }, setLimits: async () => {},
};
const realFetch = globalThis.fetch;
let srv, srvOff;
before(async () => {
    globalThis.fetch = (url, opts = {}) => { if (new URL(String(url)).hostname === '127.0.0.1') return realFetch(url, opts); state.sent += 1; return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })); };
    const mk = (p) => { const app = express(); app.use(express.json()); app.locals.proxyAdmin = p; app.locals.verifyUser = async () => 'owner-1'; app.use('/api/deploy', router); return listen(app); };
    srv = await mk(proxy); srvOff = await mk({ configured: false });
});
after(async () => { globalThis.fetch = realFetch; unstub(); await srv.close(); await srvOff.close(); });

const quiet = async (fn) => { const w = console.warn, l = console.log, e = console.error; console.warn = console.log = console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; console.error = e; } };
const publish = (subdomain = 'my-app', s = srv) => quiet(() => realFetch(`${s.base}/api/deploy/${PROJECT}/deploy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'owner-1', subdomain }) }));
const names = () => state.calls.map((c) => c[0]);
const down = () => { throw new ProxyAdminError(0, 'unreachable'); };

test('a name no project has used publishes and registers', async () => {
    reset();
    assert.equal((await publish()).status, 200);
    assert.deepEqual(names().slice(0, 2), ['get', 'ensure']);
});

test('a name the platform already knows, that this project does not hold, is answered as taken and nothing is published', async () => {
    reset(); state.getApp = () => ({ enabled: false, connectors: [] });
    const r = await publish();
    assert.equal(r.status, 409); assert.match((await r.json()).error, /already taken/);
    assert.equal(state.sent, 0); assert.deepEqual(names(), ['get']);
});

test('a name another project shows as its published address is answered as taken', async () => {
    reset(); state.otherPublished = ['https://my-app.vibebuild.cc'];
    assert.equal((await publish()).status, 409);
    assert.equal(state.sent, 0); assert.deepEqual(names(), []);
});

test('when a new name cannot be checked the publish asks to be retried and nothing is published', async () => {
    for (const failure of [down, () => { throw new ProxyAdminError(500, 'http_500'); }, () => { throw new ProxyAdminError(404, 'not_found'); }, () => { throw new ProxyAdminError(401, 'unauthorized'); }]) {
        reset(); state.getApp = failure;
        assert.equal((await publish()).status, 503); assert.equal(state.sent, 0); assert.deepEqual(names(), ['get']);
    }
    for (const read of ['held', 'own', 'published']) {
        reset(); state.breakRead = read;
        assert.equal((await publish()).status, 503, read); assert.equal(state.sent, 0, read);
    }
});

test('without a configured proxy a new name publishes', async () => {
    reset();
    assert.equal((await publish('my-app', srvOff)).status, 200);
});

test('republishing a name the project holds, or shows as its published address, never asks the proxy about it', async () => {
    reset(); state.getApp = down; state.records = [{ subdomain: 'my-app', project_id: PROJECT, id: 'd1' }];
    assert.equal((await publish()).status, 200); assert.equal(names().includes('get'), false); assert.equal(names().includes('ensure'), true);
    for (const url of ['https://my-app.vibebuild.cc', 'https://my-app.vibebuild.cc/']) {
        reset(); state.getApp = down; state.publishedUrl = url;
        assert.equal((await publish()).status, 200, url); assert.equal(names().includes('get'), false);
    }
});

test('a name recorded for another project stays refused', async () => {
    reset(); state.records = [{ subdomain: 'my-app', project_id: 'proj-2', id: 'd2' }];
    assert.equal((await publish()).status, 409); assert.equal(state.sent, 0);
});

test('a preview under the project\'s own preview name is not a name check', async () => {
    reset(); state.getApp = down;
    assert.equal((await publish(`preview-${PROJECT.slice(0, 12)}`)).status, 200);
    assert.equal(names().includes('get'), false);
});

test('a new name whose record could not be saved is not registered, so the retry is not refused', async () => {
    reset(); state.upsertError = { code: '57P01' };
    assert.equal((await publish()).status, 200);
    assert.deepEqual(names(), ['get']);
    reset(); state.upsertError = { code: '57P01' }; state.records = [{ subdomain: 'my-app', project_id: PROJECT, id: 'd1' }];
    assert.equal((await publish()).status, 200);
    assert.equal(names().includes('ensure'), true, 'a name the project already holds is still kept up to date');
});

test('a stored address is written to again only when no other project holds the name', async () => {
    reset(); state.records = [{ subdomain: 'mine', project_id: PROJECT }, { subdomain: 'theirs', project_id: 'proj-2' }];
    assert.equal(await heldByAnotherProject(supabase, 'mine', PROJECT), false);
    assert.equal(await heldByAnotherProject(supabase, 'unrecorded', PROJECT), false);
    assert.equal(await heldByAnotherProject(supabase, 'theirs', PROJECT), true);
    state.breakRead = 'held';
    assert.equal(await heldByAnotherProject(supabase, 'mine', PROJECT), true, 'unknown counts as held');
});
